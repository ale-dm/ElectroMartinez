const mongoose = require('mongoose');
const crypto = require('crypto');
const Order = require('../models/Order');
const ReturnModel = require('../models/Return');
const Product = require('../models/Product');
const Refund = require('../models/Refund');
const Notification = require('../models/Notification');
const stripeService = require('./stripeService');
const emailService = require('./emailService');
const { releaseOrderReservation } = require('./reservationService');
const { toCents, fromCents } = require('./pricingService');

const STALE_CLAIM_MS = 60 * 1000;
const isFailedStatus = (status) => status === 'failed' || status === 'canceled';

class RefundError extends Error {
    constructor(message, status = 400, code = null) {
        super(message);
        this.name = 'RefundError';
        this.status = status;
        this.code = code;
    }
}

const isValidObjectId = (value) => (
    value &&
    (value instanceof mongoose.Types.ObjectId || mongoose.Types.ObjectId.isValid(String(value)))
);

const staleBefore = (now = Date.now()) => new Date(now - STALE_CLAIM_MS);

const claimAvailableFilter = (now) => ({
    $or: [
        { refundClaimedAt: { $exists: false } },
        { refundClaimedAt: null },
        { refundClaimedAt: { $lt: staleBefore(now) } }
    ]
});

const claimOrderOperation = async (orderId, token, { excludeCancelled = true } = {}) => {
    const now = Date.now();
    const filter = {
        _id: orderId,
        ...claimAvailableFilter(now)
    };
    if (excludeCancelled) filter.orderStatus = { $ne: 'cancelado' };

    return Order.findOneAndUpdate(
        filter,
        { $set: { refundClaimedAt: new Date(now), refundClaimToken: token } },
        { new: true }
    );
};

const releaseOrderOperation = async (orderId, token) => {
    await Order.updateOne(
        { _id: orderId, refundClaimToken: token },
        { $unset: { refundClaimedAt: 1, refundClaimToken: 1 } }
    );
};

const claimReturnOperation = async (returnId, token, requiredStatus) => {
    const now = Date.now();
    const filter = {
        _id: returnId,
        ...claimAvailableFilter(now)
    };
    if (Array.isArray(requiredStatus)) {
        filter.status = { $in: requiredStatus };
    } else {
        filter.status = requiredStatus;
    }

    return ReturnModel.findOneAndUpdate(
        filter,
        { $set: { refundClaimedAt: new Date(now), refundClaimToken: token } },
        { new: true }
    );
};

const releaseReturnOperation = async (returnId, token) => {
    await ReturnModel.updateOne(
        { _id: returnId, refundClaimToken: token },
        { $unset: { refundClaimedAt: 1, refundClaimToken: 1 } }
    );
};

const newClaimToken = () => crypto.randomUUID();

const normalizeRefundStatus = (status, eventType) => {
    if (eventType === 'refund.failed') return 'failed';
    if (status === undefined || status === null || status === '') return 'succeeded';
    const value = typeof status === 'string' ? status.toLowerCase() : '';
    if (!value) return 'succeeded';
    if (value === 'succeeded') return 'succeeded';
    if (value === 'failed') return 'failed';
    if (value === 'canceled' || value === 'cancelled') return 'canceled';
    return 'pending';
};

const paymentIntentIdOf = (object) => {
    if (!object) return null;
    if (typeof object.payment_intent === 'string') return object.payment_intent;
    if (object.payment_intent && typeof object.payment_intent.id === 'string') {
        return object.payment_intent.id;
    }
    return null;
};

const recordRefund = async ({
    refundId,
    orderId,
    returnId,
    amountCents,
    status,
    purpose,
    paymentIntentId
}) => {
    if (typeof refundId !== 'string' || !refundId) {
        throw new RefundError('Reembolso no válido', 400, 'INVALID_REFUND');
    }
    if (!isValidObjectId(orderId)) {
        throw new RefundError('Pedido no válido', 400, 'INVALID_ORDER');
    }
    const cents = Math.max(0, Math.round(Number(amountCents) || 0));
    const amount = fromCents(cents);
    const normalizedStatus = normalizeRefundStatus(status);
    const returnValue = isValidObjectId(returnId) ? returnId : undefined;
    const normalizedPurpose = ['return', 'order_cancel', 'external'].includes(purpose)
        ? purpose
        : (returnValue ? 'return' : 'external');

    let existing = await Refund.findOne({ refundId });
    if (!existing) {
        try {
            const created = await Refund.create({
                refundId,
                order: orderId,
                ...(returnValue ? { return: returnValue } : {}),
                amount,
                status: normalizedStatus,
                purpose: normalizedPurpose,
                stripePaymentIntentId: paymentIntentId || undefined
            });
            if (normalizedStatus === 'succeeded') {
                await Order.updateOne({ _id: orderId }, { $inc: { refundedAmount: amount } });
            }
            return { record: created, transitioned: true };
        } catch (error) {
            if (!error || error.code !== 11000) throw error;
            existing = await Refund.findOne({ refundId });
            if (!existing) throw error;
        }
    }

    const existingStatus = existing.status || 'pending';
    const missingFields = {};
    if (returnValue && !existing.return) missingFields.return = returnValue;
    if (normalizedPurpose !== 'external' && existing.purpose === 'external') {
        missingFields.purpose = normalizedPurpose;
    }
    if (paymentIntentId && !existing.stripePaymentIntentId) {
        missingFields.stripePaymentIntentId = paymentIntentId;
    }

    // Un fallo (o cancelación) es terminal: no se vuelve a succeeded con avisos viejos.
    if (isFailedStatus(existingStatus)) {
        if (Object.keys(missingFields).length > 0) {
            const updated = await Refund.findOneAndUpdate(
                { refundId },
                { $set: missingFields },
                { new: true }
            );
            return { record: updated || existing, transitioned: false };
        }
        return { record: existing, transitioned: false };
    }

    let nextStatus = existingStatus;
    if (existingStatus === 'succeeded') {
        if (isFailedStatus(normalizedStatus)) nextStatus = normalizedStatus;
    } else if (normalizedStatus === 'succeeded' || isFailedStatus(normalizedStatus)) {
        nextStatus = normalizedStatus;
    }

    if (nextStatus === existingStatus) {
        if (Object.keys(missingFields).length > 0) {
            const updated = await Refund.findOneAndUpdate(
                { refundId },
                { $set: missingFields },
                { new: true }
            );
            return { record: updated || existing, transitioned: false };
        }
        return { record: existing, transitioned: false };
    }

    const transitioned = await Refund.findOneAndUpdate(
        { refundId, status: existingStatus },
        {
            $set: {
                status: nextStatus,
                ...missingFields
            }
        },
        { new: true }
    );

    if (!transitioned) {
        const fresh = await Refund.findOne({ refundId });
        return { record: fresh || existing, transitioned: false };
    }

    const delta = nextStatus === 'succeeded'
        ? transitioned.amount
        : (existingStatus === 'succeeded' && isFailedStatus(nextStatus) ? -transitioned.amount : 0);
    if (delta !== 0) {
        await Order.updateOne(
            { _id: transitioned.order },
            { $inc: { refundedAmount: delta } }
        );
    }
    return { record: transitioned, transitioned: true };
};

const getCommittedRefundState = async (orderId) => {
    const refunds = await Refund.find({
        order: orderId,
        status: { $in: ['pending', 'succeeded'] }
    })
        .select('amount status return')
        .lean();

    let committedCents = 0;
    let pendingCount = 0;
    const linkedReturnIds = new Set();
    for (const refund of refunds) {
        committedCents += Math.max(0, toCents(refund.amount) || 0);
        if (refund.status === 'pending') pendingCount += 1;
        if (refund.return) linkedReturnIds.add(String(refund.return));
    }

    // Devoluciones antiguas/anotadas a mano sin registro en Refund.
    const legacyReturns = await ReturnModel.find({
        order: orderId,
        status: 'reembolsada'
    })
        .select('refundAmount')
        .lean();
    for (const returnRequest of legacyReturns) {
        if (linkedReturnIds.has(String(returnRequest._id))) continue;
        committedCents += Math.max(0, toCents(returnRequest.refundAmount) || 0);
    }

    return { committedCents, pendingCount };
};

const getExternalCommittedRefundCents = async (orderId) => {
    if (!isValidObjectId(orderId)) return 0;
    const refunds = await Refund.find({
        order: orderId,
        status: { $in: ['pending', 'succeeded'] },
        $or: [
            { return: { $exists: false } },
            { return: null }
        ]
    })
        .select('amount')
        .lean();
    return refunds.reduce((total, refund) => (
        total + Math.max(0, toCents(refund.amount) || 0)
    ), 0);
};

const restockOrderItems = async (orderId) => {
    const order = await Order.findById(orderId).select('items paymentFlow').lean();
    if (!order) return;

    const isCheckout = order.paymentFlow === 'stripe_checkout';
    const quantities = new Map();
    for (const item of order.items || []) {
        // En Checkout solo se repone lo que ya se descontó; los pedidos antiguos
        // descontaban todas sus líneas al crearse aunque no tengan stockStatus.
        if (isCheckout && item.stockStatus !== 'done') continue;
        const productId = item.product && item.product._id ? item.product._id : item.product;
        if (!isValidObjectId(productId)) continue;
        const quantity = Number(item.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0) continue;
        const key = String(productId);
        quantities.set(key, (quantities.get(key) || 0) + Math.floor(quantity));
    }

    // Las unidades de devoluciones ya reembolsadas no se reponen al cancelar: las
    // revendibles ya las repuso su devolución y las no revendibles no vuelven al stock.
    const refundedReturns = await ReturnModel.find({
        order: orderId,
        status: 'reembolsada'
    })
        .select('items')
        .lean();
    for (const returnRequest of refundedReturns) {
        for (const item of returnRequest.items || []) {
            const productId = item && item.product && item.product._id
                ? item.product._id
                : item && item.product;
            if (!isValidObjectId(productId)) continue;
            const key = String(productId);
            if (!quantities.has(key)) continue;
            const quantity = Number(item.quantity);
            if (!Number.isFinite(quantity) || quantity <= 0) continue;
            quantities.set(key, Math.max(0, quantities.get(key) - Math.floor(quantity)));
        }
    }

    for (const [productId, quantity] of quantities) {
        if (quantity <= 0) continue;
        await Product.updateOne(
            {
                _id: productId,
                restockedOrderIds: { $ne: orderId }
            },
            {
                $inc: { quantity },
                $addToSet: { restockedOrderIds: orderId }
            }
        );
    }
};

const restockReturnItems = async (returnRequest) => {
    if (!returnRequest || !returnRequest.restock) return false;
    const returnId = returnRequest._id;
    const orderId = returnRequest.order && returnRequest.order._id
        ? returnRequest.order._id
        : returnRequest.order;
    if (!isValidObjectId(returnId)) return false;

    const quantities = new Map();
    for (const item of returnRequest.items || []) {
        const productId = item && item.product && item.product._id
            ? item.product._id
            : item && item.product;
        if (!isValidObjectId(productId)) continue;
        const quantity = Number(item.quantity);
        if (!Number.isFinite(quantity) || quantity <= 0) continue;
        const key = String(productId);
        quantities.set(key, (quantities.get(key) || 0) + Math.floor(quantity));
    }

    for (const [productId, quantity] of quantities) {
        if (quantity <= 0) continue;
        const filter = {
            _id: productId,
            restockedReturnIds: { $ne: returnId }
        };
        if (isValidObjectId(orderId)) {
            // Si el pedido ya se canceló y repuso sus unidades, no se reponen otra vez.
            filter.restockedOrderIds = { $ne: orderId };
        }
        await Product.updateOne(
            filter,
            {
                $inc: { quantity },
                $addToSet: { restockedReturnIds: returnId }
            }
        );
    }

    await ReturnModel.updateOne(
        { _id: returnId },
        { $set: { restockedAt: new Date() } }
    );
    return true;
};

const notifyReturnRefunded = async (returnId) => {
    try {
        const returnRequest = await ReturnModel.findById(returnId)
            .populate('user', 'name email');
        if (!returnRequest || !returnRequest.user || !returnRequest.user.email) return;
        const emailTemplate = emailService.returnStatusEmail(
            returnRequest.user.name,
            returnRequest.user.email,
            returnRequest.returnNumber,
            'reembolsada',
            {
                refundAmount: returnRequest.refundAmount,
                refundMethod: returnRequest.refundMethod
            }
        );
        await emailService.sendEmail(emailTemplate);
    } catch (error) {
        console.error(
            'Error enviando email de devolución reembolsada:',
            error && error.name ? error.name : 'error'
        );
    }
};

const finalizeReturnRefund = async (returnId, { sendEmail = true, refundId = null } = {}) => {
    if (!isValidObjectId(returnId)) return { returnDoc: null, changed: false };
    const now = new Date();
    const updated = await ReturnModel.findOneAndUpdate(
        { _id: returnId, status: { $in: ['recibida', 'inspeccion'] } },
        {
            $set: {
                status: 'reembolsada',
                refundStatus: 'completado',
                refundedAt: now,
                completedAt: now,
                ...(refundId ? { stripeRefundId: refundId } : {})
            },
            $push: {
                statusHistory: {
                    status: 'reembolsada',
                    changedAt: now
                }
            }
        },
        { new: true }
    );

    if (!updated) {
        const current = await ReturnModel.findById(returnId);
        if (!current) return { returnDoc: null, changed: false };
        if (current.status === 'reembolsada') {
            if (current.restock && !current.restockedAt) {
                await restockReturnItems(current);
            }
            return { returnDoc: await ReturnModel.findById(returnId), changed: false };
        }
        return { returnDoc: current, changed: false };
    }

    if (updated.restock) {
        await restockReturnItems(updated);
    }
    if (sendEmail) {
        await notifyReturnRefunded(returnId);
    }
    return { returnDoc: await ReturnModel.findById(returnId), changed: true };
};

const notifyOrderCancelled = async (orderId) => {
    try {
        const order = await Order.findById(orderId).populate('user', 'name email');
        if (!order || !order.user) return;

        try {
            await Notification.create({
                user: order.user._id,
                type: 'order_status',
                title: '❌ Tu pedido ha sido cancelado',
                message: `El estado de tu pedido ${order.orderNumber} ha cambiado a: cancelado`,
                link: '/dashboard/user',
                relatedOrder: order._id,
                dedupeKey: `order-cancelled:${order._id}`
            });
        } catch (error) {
            if (!error || error.code !== 11000) throw error;
        }

        if (process.env.RESEND_API_KEY) {
            const emailTemplate = emailService.orderStatusEmail(
                order.user.name,
                order.user.email,
                order.orderNumber,
                'pendiente',
                'cancelado'
            );
            await emailService.sendEmail(emailTemplate);
        }
    } catch (error) {
        console.error(
            'Error avisando de la cancelación del pedido:',
            error && error.name ? error.name : 'error'
        );
    }
};

const finalizeOrderCancellation = async (orderId) => {
    const now = new Date();
    const updated = await Order.findOneAndUpdate(
        { _id: orderId, orderStatus: { $ne: 'cancelado' } },
        { $set: { orderStatus: 'cancelado', cancelledAt: now } },
        { new: true }
    );

    if (updated) {
        await releaseOrderReservation(updated);
        await restockOrderItems(orderId);
        await notifyOrderCancelled(orderId);
        return { order: await Order.findById(orderId), changed: true };
    }

    const current = await Order.findById(orderId);
    if (!current) return { order: null, changed: false };
    // Solo se reintenta la reposición de un pedido cancelado por este código.
    if (current.cancelledAt) {
        await releaseOrderReservation(current);
        await restockOrderItems(orderId);
    }
    return { order: await Order.findById(orderId), changed: false };
};

const createStripeRefundForOrder = async ({
    order,
    amountCents,
    purpose,
    returnId,
    idempotencyKey
}) => {
    const cents = Math.round(Number(amountCents));
    if (!Number.isFinite(cents) || cents <= 0) {
        throw new RefundError('Importe de reembolso no válido', 400, 'INVALID_REFUND_AMOUNT');
    }
    if (!order || !order.stripePaymentIntentId) {
        throw new RefundError('El pedido no tiene cobro en Stripe', 409, 'NO_STRIPE_CHARGE');
    }

    const metadata = {
        orderId: order._id.toString(),
        purpose
    };
    if (returnId) metadata.returnId = returnId.toString();

    const refund = await stripeService.createRefund(
        {
            payment_intent: order.stripePaymentIntentId,
            amount: cents,
            metadata
        },
        { idempotencyKey }
    );

    if (!refund || typeof refund.id !== 'string' || !refund.id) {
        throw new RefundError('No se ha podido completar el reembolso', 502, 'REFUND_FAILED');
    }

    const returnedAmount = Number(refund.amount);
    const amountCentsResult = Number.isFinite(returnedAmount) && returnedAmount >= 0
        ? Math.round(returnedAmount)
        : cents;

    return {
        refundId: refund.id,
        status: normalizeRefundStatus(refund.status),
        amountCents: amountCentsResult
    };
};

const processStripeRefundEvent = async (refund, eventType) => {
    if (!refund || typeof refund !== 'object' || typeof refund.id !== 'string' || !refund.id) {
        console.error(`Aviso de Stripe ${eventType} sin reembolso válido`);
        return { handled: false, reason: 'invalid_refund' };
    }

    const refundId = refund.id;
    const existing = await Refund.findOne({ refundId }).lean();
    const metadata = refund.metadata && typeof refund.metadata === 'object'
        ? refund.metadata
        : {};
    const paymentIntentId = paymentIntentIdOf(refund);

    let order = null;
    if (metadata.orderId && isValidObjectId(metadata.orderId)) {
        order = await Order.findById(metadata.orderId);
    }

    let returnId = existing && existing.return ? String(existing.return) : null;
    if (!returnId && metadata.returnId && isValidObjectId(metadata.returnId)) {
        const returnRequest = await ReturnModel.findById(metadata.returnId).select('order');
        if (returnRequest) {
            returnId = String(returnRequest._id);
            if (!order) order = await Order.findById(returnRequest.order);
        }
    }
    if (!order && returnId) {
        const returnRequest = await ReturnModel.findById(returnId).select('order');
        if (returnRequest) order = await Order.findById(returnRequest.order);
    }
    if (!order && paymentIntentId) {
        order = await Order.findOne({ stripePaymentIntentId: paymentIntentId });
    }
    if (!order && existing) {
        order = await Order.findById(existing.order);
    }

    if (!order) {
        console.error(`Aviso de Stripe ${eventType}: reembolso sin pedido`);
        return { handled: true, orderFound: false, reason: 'order_not_found' };
    }

    if (returnId) {
        const returnRequest = await ReturnModel.findById(returnId).select('order');
        if (!returnRequest || String(returnRequest.order) !== String(order._id)) {
            returnId = null;
        }
    }

    let purpose = existing && existing.purpose ? existing.purpose : 'external';
    if (['return', 'order_cancel', 'external'].includes(metadata.purpose)) {
        purpose = metadata.purpose;
    } else if (returnId) {
        purpose = 'return';
    }

    let amountCents;
    if (refund.amount !== undefined && refund.amount !== null) {
        const rawAmount = Number(refund.amount);
        if (!Number.isFinite(rawAmount) || rawAmount < 0) {
            console.error(`Aviso de Stripe ${eventType} con importe no válido`);
            return { handled: false, reason: 'invalid_amount' };
        }
        amountCents = Math.round(rawAmount);
    } else if (existing && Number.isFinite(Number(existing.amount))) {
        amountCents = Math.round(Number(existing.amount) * 100);
    } else {
        console.error(`Aviso de Stripe ${eventType} sin importe`);
        return { handled: false, reason: 'invalid_amount' };
    }

    const status = normalizeRefundStatus(refund.status, eventType);
    const recorded = await recordRefund({
        refundId,
        orderId: order._id,
        returnId,
        amountCents,
        status,
        purpose,
        paymentIntentId
    });
    const finalStatus = recorded.record.status;

    if (finalStatus === 'pending') {
        if (returnId) {
            await ReturnModel.updateOne(
                { _id: returnId, status: { $ne: 'reembolsada' } },
                { $set: { refundStatus: 'procesando', stripeRefundId: refundId } }
            );
        }
    } else if (finalStatus === 'succeeded') {
        if (recorded.record.return) {
            await finalizeReturnRefund(String(recorded.record.return), {
                sendEmail: true,
                refundId
            });
        }
        if (recorded.record.purpose === 'order_cancel') {
            await finalizeOrderCancellation(order._id);
        }
    } else {
        const failedReturnId = recorded.record.return ? String(recorded.record.return) : returnId;
        if (failedReturnId) {
            // Si el fallo es del reembolso vigente de la devolución (aunque ya estuviera
            // marcada reembolsada), se marca fallido para avisar en el panel.
            const currentReturn = await ReturnModel.findById(failedReturnId).select('stripeRefundId').lean();
            if (
                !currentReturn ||
                !currentReturn.stripeRefundId ||
                currentReturn.stripeRefundId === refundId
            ) {
                await ReturnModel.updateOne(
                    { _id: failedReturnId },
                    { $set: { refundStatus: 'fallido' } }
                );
            }
        }
    }

    return {
        handled: true,
        refundId,
        status: finalStatus,
        orderId: order._id.toString()
    };
};

const getOrderRefundPanelInfo = async (orderId) => {
    const empty = {
        refundPending: false,
        refundInProgress: false,
        refundFailed: false,
        failedRefundAmount: 0,
        refundWarning: null
    };
    if (!isValidObjectId(orderId)) return empty;

    const [pending, refunds, failedReturns, orderClaim] = await Promise.all([
        Refund.exists({ order: orderId, status: 'pending' }),
        Refund.find({ order: orderId })
            .select('amount status purpose return createdAt')
            .lean(),
        ReturnModel.find({ order: orderId, refundStatus: 'fallido' })
            .select('_id refundAmount')
            .lean(),
        Order.findById(orderId).select('+refundClaimedAt +refundClaimToken').lean()
    ]);

    const claimedAt = orderClaim && orderClaim.refundClaimedAt
        ? new Date(orderClaim.refundClaimedAt).getTime()
        : 0;
    const refundInProgress = Boolean(claimedAt && Date.now() - claimedAt < STALE_CLAIM_MS);

    const failedReturnsById = new Map(
        failedReturns.map((returnRequest) => [String(returnRequest._id), returnRequest])
    );
    const coveredReturnIds = new Set();
    let failedCents = 0;

    for (const refund of refunds) {
        if (!isFailedStatus(refund.status)) continue;
        const cents = Math.max(0, toCents(refund.amount) || 0);
        if (refund.return) {
            const returnId = String(refund.return);
            if (!failedReturnsById.has(returnId)) continue;
            failedCents += cents;
            coveredReturnIds.add(returnId);
            continue;
        }
        const superseded = refunds.some((other) => (
            other.status === 'succeeded' &&
            other.purpose === refund.purpose &&
            !other.return &&
            new Date(other.createdAt).getTime() > new Date(refund.createdAt).getTime()
        ));
        if (!superseded) failedCents += cents;
    }

    for (const [returnId, returnRequest] of failedReturnsById) {
        if (coveredReturnIds.has(returnId)) continue;
        failedCents += Math.max(0, toCents(returnRequest.refundAmount) || 0);
    }

    const failedRefundAmount = fromCents(failedCents);
    const refundFailed = failedCents > 0;
    return {
        refundPending: Boolean(pending),
        refundInProgress,
        refundFailed,
        failedRefundAmount,
        refundWarning: refundFailed
            ? `Un reembolso de ${failedRefundAmount.toFixed(2)} € ha fallado: el dinero no ha llegado; hay que devolverlo a mano.`
            : null
    };
};

module.exports = {
    STALE_CLAIM_MS,
    RefundError,
    newClaimToken,
    claimOrderOperation,
    releaseOrderOperation,
    claimReturnOperation,
    releaseReturnOperation,
    recordRefund,
    getCommittedRefundState,
    getExternalCommittedRefundCents,
    getOrderRefundPanelInfo,
    createStripeRefundForOrder,
    finalizeReturnRefund,
    finalizeOrderCancellation,
    restockOrderItems,
    restockReturnItems,
    processStripeRefundEvent
};
