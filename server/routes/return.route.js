const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Return = require('../models/Return');
const Order = require('../models/Order');
const auth = require('../middleware/auth');
const adminAuth = require('../middleware/adminAuth');
const { sendEmail, returnConfirmationEmail, returnStatusEmail } = require('../services/emailService');
const { generateReturnLabel } = require('../services/pdfService');
const {
    ACTIVE_STATUSES,
    ReturnError,
    isReturnStatus,
    canTransition,
    assertTransition,
    parseRequestedReturnItems,
    validateRequestedQuantities,
    calculateRefundLimit,
    normalizeRefundAmountCents
} = require('../services/returnService');
const { fromCents } = require('../services/pricingService');
const stripeService = require('../services/stripeService');
const {
    RefundError,
    STALE_CLAIM_MS,
    newClaimToken,
    claimReturnOperation,
    releaseReturnOperation,
    claimOrderOperation,
    releaseOrderOperation,
    recordRefund,
    getExternalCommittedRefundCents,
    createStripeRefundForOrder,
    finalizeReturnRefund,
    restockReturnItems
} = require('../services/refundService');
const Refund = require('../models/Refund');

const RETURN_REASONS = ['defectuoso', 'no_funciona', 'diferente_al_pedido', 'danado_en_envio', 'no_lo_quiero', 'otro'];

const isValidId = (id) => typeof id === 'string' && mongoose.isValidObjectId(id);

const orderItemProductId = (product) => {
    if (!product) return '';
    if (typeof product === 'string') return product;
    if (typeof product === 'object' && product._id) return String(product._id);
    return String(product);
};

const claimAvailableFilter = () => ({
    $or: [
        { refundClaimedAt: { $exists: false } },
        { refundClaimedAt: null },
        { refundClaimedAt: { $lt: new Date(Date.now() - STALE_CLAIM_MS) } }
    ]
});

const hasStripeCharge = (order) => Boolean(
    order &&
    order.paymentFlow === 'stripe_checkout' &&
    order.paymentStatus === 'pagado' &&
    typeof order.stripePaymentIntentId === 'string' &&
    order.stripePaymentIntentId.trim()
);

const isReturnErrorLike = (error) => (
    error instanceof ReturnError || error instanceof RefundError
);

const handleRouteError = (res, error, logMessage) => {
    if (isReturnErrorLike(error)) {
        return res.status(error.status).json({
            message: error.message,
            ...(error.code ? { code: error.code } : {})
        });
    }
    console.error(logMessage, error);
    return res.status(500).json({ message: 'Error del servidor' });
};

const refundCapMessage = (capAmount) => (
    `El importe de reembolso no puede superar ${capAmount.toFixed(2)} €`
);

const sendReturnStatusEmail = async (returnRequest, status, additionalInfo = {}) => {
    try {
        if (!returnRequest || !returnRequest.user || !returnRequest.user.email) return;
        const emailTemplate = returnStatusEmail(
            returnRequest.user.name,
            returnRequest.user.email,
            returnRequest.returnNumber,
            status,
            additionalInfo
        );
        await sendEmail(emailTemplate);
    } catch (emailError) {
        console.error('Error enviando email de actualización:', emailError);
    }
};

// @route   POST /api/returns
// @desc    Crear solicitud de devolución
// @access  Private
router.post('/', auth, async (req, res) => {
    try {
        const { orderId, items, reason, description } = req.body || {};

        if (!isValidId(orderId)) {
            return res.status(404).json({ message: 'Pedido no encontrado' });
        }

        // Verificar que el pedido existe y pertenece al usuario
        const order = await Order.findById(orderId).populate('user', 'name email');

        if (!order) {
            return res.status(404).json({ message: 'Pedido no encontrado' });
        }

        if (!order.user || order.user._id.toString() !== req.user.id) {
            return res.status(403).json({ message: 'No autorizado' });
        }

        // Verificar que el pedido está entregado
        if (!['entregado'].includes(order.orderStatus)) {
            return res.status(400).json({
                message: 'Solo se pueden devolver pedidos entregados'
            });
        }

        // Verificar que está dentro del plazo de devolución (30 días)
        const deliveredDate = order.deliveredAt || order.updatedAt;
        const daysSinceDelivery = Math.floor((Date.now() - new Date(deliveredDate)) / (1000 * 60 * 60 * 24));

        if (daysSinceDelivery > 30) {
            return res.status(400).json({
                message: 'El plazo de devolución de 30 días ha expirado'
            });
        }

        const orderReturns = await Return.find({ order: orderId });

        // Verificar que no existe una devolución activa para este pedido
        const existingReturn = orderReturns.find((item) => ACTIVE_STATUSES.includes(item.status || 'pendiente'));

        if (existingReturn) {
            return res.status(400).json({
                message: 'Ya existe una solicitud de devolución para este pedido',
                returnNumber: existingReturn.returnNumber
            });
        }

        if (!RETURN_REASONS.includes(reason)) {
            return res.status(400).json({ message: 'Motivo de devolución no válido' });
        }

        const requestedTotals = parseRequestedReturnItems(items);

        // Validar que los productos están en el pedido y que no se superan las unidades pendientes
        validateRequestedQuantities({ order, returns: orderReturns, requestedTotals });

        const returnItems = [];
        const reasonByProduct = new Map();
        for (const item of items) {
            const productId = item.product.trim();
            const itemReason = item.reason || reason;
            if (!RETURN_REASONS.includes(itemReason)) {
                return res.status(400).json({ message: 'Motivo de devolución no válido' });
            }
            if (!reasonByProduct.has(productId)) {
                reasonByProduct.set(productId, itemReason);
            }
        }

        for (const [productId, quantity] of requestedTotals) {
            const itemReason = reasonByProduct.get(productId) || reason;
            const orderItem = order.items.find((oi) => orderItemProductId(oi.product) === productId);
            returnItems.push({
                product: orderItem.product,
                name: orderItem.name,
                quantity,
                price: orderItem.price,
                image: orderItem.image,
                reason: itemReason
            });
        }

        // Calcular el importe máximo reembolsable (lo pagado por estas unidades,
        // con el cupón repartido en proporción y descontando reembolsos anteriores)
        const externalRefundedCents = await getExternalCommittedRefundCents(orderId);
        const limit = calculateRefundLimit({
            order,
            previousReturns: orderReturns,
            items: returnItems,
            externalRefundedCents
        });

        // Crear la devolución
        const returnRequest = new Return({
            user: req.user.id,
            order: orderId,
            items: returnItems,
            reason: reason,
            description: description,
            refundAmount: limit.capAmount,
            refundMethod: order.paymentMethod === 'contrareembolso' ? 'transferencia' : 'original'
        });

        try {
            await returnRequest.save();
        } catch (saveError) {
            if (saveError && saveError.code === 11000) {
                return res.status(400).json({
                    message: 'Ya existe una solicitud de devolución para este pedido'
                });
            }
            throw saveError;
        }

        // Enviar email de confirmación
        try {
            const emailTemplate = returnConfirmationEmail(
                order.user.name,
                order.user.email,
                returnRequest
            );
            await sendEmail(emailTemplate);
        } catch (emailError) {
            console.error('Error enviando email de confirmación de devolución:', emailError);
        }

        res.status(201).json({
            success: true,
            message: 'Solicitud de devolución creada correctamente',
            return: returnRequest
        });

    } catch (error) {
        return handleRouteError(res, error, 'Error creando devolución:');
    }
});

// @route   GET /api/returns/user
// @desc    Obtener devoluciones del usuario
// @access  Private
router.get('/user', auth, async (req, res) => {
    try {
        const returns = await Return.find({ user: req.user.id })
            .populate('order', 'orderNumber totalPrice createdAt')
            .sort({ createdAt: -1 });

        res.json(returns);
    } catch (error) {
        console.error('Error obteniendo devoluciones:', error);
        res.status(500).json({ message: 'Error del servidor' });
    }
});

// @route   GET /api/returns/:id
// @desc    Obtener detalle de una devolución
// @access  Private
router.get('/:id', auth, async (req, res) => {
    try {
        if (!isValidId(req.params.id)) {
            return res.status(404).json({ message: 'Devolución no encontrada' });
        }
        const returnRequest = await Return.findById(req.params.id)
            .populate('order', 'orderNumber totalPrice shippingAddress createdAt items')
            .populate('user', 'name email');

        if (!returnRequest) {
            return res.status(404).json({ message: 'Devolución no encontrada' });
        }

        // Verificar que pertenece al usuario (o es admin)
        if (returnRequest.user._id.toString() !== req.user.id && req.user.role !== 'admin') {
            return res.status(403).json({ message: 'No autorizado' });
        }

        res.json(returnRequest);
    } catch (error) {
        console.error('Error obteniendo devolución:', error);
        res.status(500).json({ message: 'Error del servidor' });
    }
});

// @route   GET /api/returns/:id/label
// @desc    Descargar etiqueta de devolución
// @access  Private
router.get('/:id/label', auth, async (req, res) => {
    try {
        if (!isValidId(req.params.id)) {
            return res.status(404).json({ message: 'Devolución no encontrada' });
        }
        const returnRequest = await Return.findById(req.params.id)
            .populate('order', 'orderNumber');

        if (!returnRequest) {
            return res.status(404).json({ message: 'Devolución no encontrada' });
        }

        // Verificar propiedad
        if (returnRequest.user.toString() !== req.user.id && req.user.role !== 'admin') {
            return res.status(403).json({ message: 'No autorizado' });
        }

        // Solo generar etiqueta si está aprobada
        if (!['aprobada', 'recibida', 'inspeccion', 'reembolsada'].includes(returnRequest.status)) {
            return res.status(400).json({ 
                message: 'La devolución debe estar aprobada para generar la etiqueta' 
            });
        }

        const pdfBuffer = await generateReturnLabel(returnRequest);

        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename=etiqueta-${returnRequest.returnNumber}.pdf`,
            'Content-Length': pdfBuffer.length
        });

        res.send(pdfBuffer);
    } catch (error) {
        console.error('Error generando etiqueta:', error);
        res.status(500).json({ message: 'Error generando etiqueta' });
    }
});

// ============ RUTAS ADMIN ============

// @route   GET /api/returns/admin/all
// @desc    Obtener todas las devoluciones (Admin)
// @access  Admin
router.get('/admin/all', [auth, adminAuth], async (req, res) => {
    try {
        const { status, page = 1, limit = 20 } = req.query;

        if (status !== undefined && (typeof status !== 'string' || !isReturnStatus(status))) {
            return res.status(400).json({ message: 'Estado de devolución no válido' });
        }
        
        const query = {};
        if (status) query.status = status;

        const returns = await Return.find(query)
            .populate('user', 'name email')
            .populate('order', 'orderNumber totalPrice')
            .sort({ createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(parseInt(limit));

        const total = await Return.countDocuments(query);

        res.json({
            returns,
            total,
            pages: Math.ceil(total / limit),
            currentPage: parseInt(page)
        });
    } catch (error) {
        console.error('Error obteniendo devoluciones (admin):', error);
        res.status(500).json({ message: 'Error del servidor' });
    }
});

const fetchReturnForResponse = (id) => Return.findById(id)
    .populate('user', 'name email')
    .populate('order', 'orderNumber totalPrice');

const handleRefundReturn = async ({
    returnRequest,
    order,
    oldStatus,
    refundCents,
    restock,
    adminNotes,
    adminId,
    res
}) => {
    const returnId = returnRequest._id;
    const returnToken = newClaimToken();
    const claimedReturn = await claimReturnOperation(returnId, returnToken, oldStatus);
    if (!claimedReturn) {
        const fresh = await Return.findById(returnId).select('status refundStatus');
        if (!fresh) {
            return res.status(404).json({ message: 'Devolución no encontrada' });
        }
        if (fresh.status !== oldStatus) {
            throw new ReturnError(
                'No se puede cambiar la devolución a ese estado',
                400,
                'INVALID_TRANSITION'
            );
        }
        throw new ReturnError(
            'La devolución se está procesando. Inténtalo de nuevo.',
            409,
            'RETURN_IN_PROGRESS'
        );
    }

    const orderToken = newClaimToken();
    const claimedOrder = await claimOrderOperation(order._id, orderToken);
    if (!claimedOrder) {
        await releaseReturnOperation(returnId, returnToken);
        throw new ReturnError(
            'Hay otra operación en curso para el pedido. Inténtalo de nuevo.',
            409,
            'ORDER_IN_PROGRESS'
        );
    }

    try {
        const freshOrder = await Order.findById(order._id);
        if (!freshOrder) {
            throw new ReturnError('Pedido no encontrado', 404, 'ORDER_NOT_FOUND');
        }

        const otherReturns = await Return.find({
            order: order._id,
            _id: { $ne: returnId }
        });
        const externalRefundedCents = await getExternalCommittedRefundCents(order._id);
        const limit = calculateRefundLimit({
            order: freshOrder,
            previousReturns: otherReturns,
            items: returnRequest.items,
            externalRefundedCents
        });
        if (refundCents > limit.capCents) {
            throw new ReturnError(
                refundCapMessage(limit.capAmount),
                400,
                'REFUND_AMOUNT_EXCEEDS_CAP'
            );
        }

        const now = new Date();
        const baseSet = {
            refundAmount: fromCents(refundCents),
            restock,
            ...(adminNotes ? { adminNotes } : {})
        };
        const historyPush = {
            statusHistory: {
                status: 'reembolsada',
                changedBy: adminId,
                changedAt: now
            }
        };

        if (!hasStripeCharge(freshOrder)) {
            const updated = await Return.findOneAndUpdate(
                { _id: returnId, status: oldStatus, refundClaimToken: returnToken },
                {
                    $set: {
                        ...baseSet,
                        status: 'reembolsada',
                        refundStatus: 'completado',
                        refundedAt: now,
                        completedAt: now
                    },
                    $unset: { refundClaimedAt: 1, refundClaimToken: 1 },
                    $push: historyPush
                },
                { new: true }
            );
            if (!updated) {
                throw new ReturnError(
                    'No se ha podido actualizar la devolución. Inténtalo de nuevo.',
                    409,
                    'RETURN_IN_PROGRESS'
                );
            }
            if (updated.restock) {
                await restockReturnItems(updated);
            }
            if (refundCents > 0) {
                await recordRefund({
                    refundId: `manual-return-${returnId}`,
                    orderId: freshOrder._id,
                    returnId,
                    amountCents: refundCents,
                    status: 'succeeded',
                    purpose: 'return'
                });
            }
            const populated = await fetchReturnForResponse(returnId);
            await sendReturnStatusEmail(populated, 'reembolsada', {
                refundAmount: populated.refundAmount,
                refundMethod: populated.refundMethod
            });
            const warning = 'Este pedido no tiene cobro en Stripe. La devolución se ha cerrado sin reembolso automático: devuelve el dinero a mano.';
            return res.json({
                success: true,
                message: 'Estado actualizado a reembolsada. El pedido no tiene cobro en Stripe: el reembolso se hace a mano.',
                manualRefund: true,
                warning,
                return: populated
            });
        }

        if (refundCents === 0) {
            const updated = await Return.findOneAndUpdate(
                { _id: returnId, status: oldStatus, refundClaimToken: returnToken },
                {
                    $set: {
                        ...baseSet,
                        status: 'reembolsada',
                        refundStatus: 'completado',
                        refundedAt: now,
                        completedAt: now
                    },
                    $unset: { refundClaimedAt: 1, refundClaimToken: 1 },
                    $push: historyPush
                },
                { new: true }
            );
            if (!updated) {
                throw new ReturnError(
                    'No se ha podido actualizar la devolución. Inténtalo de nuevo.',
                    409,
                    'RETURN_IN_PROGRESS'
                );
            }
            if (updated.restock) {
                await restockReturnItems(updated);
            }
            const populated = await fetchReturnForResponse(returnId);
            await sendReturnStatusEmail(populated, 'reembolsada', {
                refundAmount: populated.refundAmount,
                refundMethod: populated.refundMethod
            });
            return res.json({
                success: true,
                message: 'Estado actualizado a reembolsada',
                return: populated
            });
        }

        // Un reintento tras caer el proceso no vuelve a llamar a Stripe si este reembolso ya existe.
        const existingRefund = await Refund.findOne({
            order: freshOrder._id,
            return: returnId,
            purpose: 'return',
            status: { $in: ['succeeded', 'pending'] }
        }).sort({ createdAt: -1 });

        if (existingRefund) {
            if (existingRefund.status === 'succeeded') {
                await Return.updateOne(
                    { _id: returnId, refundClaimToken: returnToken },
                    {
                        $set: {
                            ...baseSet,
                            stripeRefundId: existingRefund.refundId
                        }
                    }
                );
                await finalizeReturnRefund(returnId, {
                    sendEmail: true,
                    refundId: existingRefund.refundId
                });
                const updated = await fetchReturnForResponse(returnId);
                return res.json({
                    success: true,
                    message: 'Estado actualizado a reembolsada',
                    return: updated
                });
            }

            await Return.updateOne(
                { _id: returnId, refundClaimToken: returnToken },
                {
                    $set: {
                        ...baseSet,
                        stripeRefundId: existingRefund.refundId
                    }
                }
            );
            await Return.updateOne(
                {
                    _id: returnId,
                    refundClaimToken: returnToken,
                    status: { $ne: 'reembolsada' }
                },
                { $set: { refundStatus: 'procesando' } }
            );
            let updated = await fetchReturnForResponse(returnId);
            if (updated && updated.status === 'reembolsada') {
                await finalizeReturnRefund(returnId, {
                    sendEmail: true,
                    refundId: existingRefund.refundId
                });
                updated = await fetchReturnForResponse(returnId);
                return res.json({
                    success: true,
                    message: 'Estado actualizado a reembolsada',
                    return: updated
                });
            }
            return res.json({
                success: true,
                refundPending: true,
                message: 'El reembolso está pendiente de confirmación en Stripe.',
                return: updated
            });
        }

        await Return.updateOne(
            { _id: returnId, refundClaimToken: returnToken },
            { $set: { ...baseSet } }
        );
        await Return.updateOne(
            {
                _id: returnId,
                refundClaimToken: returnToken,
                status: { $ne: 'reembolsada' }
            },
            { $set: { refundStatus: 'procesando' } }
        );

        const failedCount = await Refund.countDocuments({
            order: freshOrder._id,
            return: returnId,
            purpose: 'return',
            status: { $in: ['failed', 'canceled'] }
        });
        const idempotencyKey = `return-refund-${returnId}-${failedCount}`;

        let result;
        try {
            result = await createStripeRefundForOrder({
                order: freshOrder,
                amountCents: refundCents,
                purpose: 'return',
                returnId,
                idempotencyKey
            });
        } catch (error) {
            await Return.updateOne(
                {
                    _id: returnId,
                    refundClaimToken: returnToken,
                    status: { $ne: 'reembolsada' }
                },
                { $set: { refundStatus: 'fallido' } }
            );
            if (error instanceof stripeService.StripeConfigError) {
                throw new ReturnError(error.message, 503, error.code);
            }
            if (error instanceof RefundError) {
                throw error;
            }
            throw new ReturnError(
                'No se ha podido completar el reembolso. No se ha cambiado nada.',
                502,
                'REFUND_FAILED'
            );
        }

        await recordRefund({
            refundId: result.refundId,
            orderId: freshOrder._id,
            returnId,
            amountCents: result.amountCents,
            status: result.status,
            purpose: 'return',
            paymentIntentId: freshOrder.stripePaymentIntentId
        });

        const nextRefundStatus = result.status === 'failed' || result.status === 'canceled'
            ? 'fallido'
            : 'procesando';
        await Return.updateOne(
            { _id: returnId, refundClaimToken: returnToken },
            { $set: { stripeRefundId: result.refundId } }
        );
        await Return.updateOne(
            {
                _id: returnId,
                refundClaimToken: returnToken,
                status: { $ne: 'reembolsada' }
            },
            { $set: { refundStatus: nextRefundStatus } }
        );
        const afterRecord = await fetchReturnForResponse(returnId);

        if (result.status === 'failed' || result.status === 'canceled') {
            if (afterRecord && afterRecord.status === 'reembolsada') {
                return res.json({
                    success: true,
                    message: 'Estado actualizado a reembolsada',
                    return: afterRecord
                });
            }
            throw new ReturnError(
                'No se ha podido completar el reembolso. No se ha cambiado nada.',
                502,
                'REFUND_FAILED'
            );
        }

        if (result.status === 'pending') {
            if (afterRecord && afterRecord.status === 'reembolsada') {
                return res.json({
                    success: true,
                    message: 'Estado actualizado a reembolsada',
                    return: afterRecord
                });
            }
            return res.json({
                success: true,
                refundPending: true,
                message: 'El reembolso está pendiente de confirmación en Stripe.',
                return: afterRecord
            });
        }

        await finalizeReturnRefund(returnId, { sendEmail: true, refundId: result.refundId });
        const updated = await fetchReturnForResponse(returnId);
        return res.json({
            success: true,
            message: 'Estado actualizado a reembolsada',
            return: updated
        });
    } finally {
        await releaseReturnOperation(returnId, returnToken);
        await releaseOrderOperation(order._id, orderToken);
    }
};

// @route   PUT /api/returns/admin/:id/status
// @desc    Actualizar estado de devolución (Admin)
// @access  Admin
router.put('/admin/:id/status', [auth, adminAuth], async (req, res) => {
    try {
        const body = req.body || {};
        const { status, adminNotes, refundAmount, rejectReason, restock } = body;

        if (!isValidId(req.params.id)) {
            return res.status(404).json({ message: 'Devolución no encontrada' });
        }
        if (!isReturnStatus(status)) {
            return res.status(400).json({ message: 'Estado de devolución no válido' });
        }
        if (restock !== undefined && typeof restock !== 'boolean') {
            return res.status(400).json({ message: 'El valor de reposición de existencias no es válido' });
        }

        const returnRequest = await Return.findById(req.params.id)
            .populate('user', 'name email')
            .populate('order', 'orderNumber totalPrice');

        if (!returnRequest) {
            return res.status(404).json({ message: 'Devolución no encontrada' });
        }

        const oldStatus = returnRequest.status || 'pendiente';
        assertTransition(oldStatus, status);

        const orderId = returnRequest.order && returnRequest.order._id
            ? returnRequest.order._id
            : returnRequest.order;
        const order = await Order.findById(orderId);
        if (!order) {
            return res.status(404).json({ message: 'Pedido no encontrado' });
        }

        const otherReturns = await Return.find({
            order: orderId,
            _id: { $ne: returnRequest._id }
        });
        const externalRefundedCents = await getExternalCommittedRefundCents(orderId);
        const limit = calculateRefundLimit({
            order,
            previousReturns: otherReturns,
            items: returnRequest.items,
            externalRefundedCents
        });

        const hasRefundAmount = Object.prototype.hasOwnProperty.call(body, 'refundAmount')
            && refundAmount !== undefined
            && refundAmount !== null;

        let newRefundCents = null;
        if (hasRefundAmount) {
            const cents = normalizeRefundAmountCents(refundAmount);
            if (cents > limit.capCents) {
                throw new ReturnError(
                    refundCapMessage(limit.capAmount),
                    400,
                    'REFUND_AMOUNT_EXCEEDS_CAP'
                );
            }
            newRefundCents = cents;
        }

        const chosenRestock = restock !== undefined
            ? restock
            : Boolean(returnRequest.restock);

        if (status === 'reembolsada') {
            const currentCents = newRefundCents !== null
                ? newRefundCents
                : normalizeRefundAmountCents(
                    returnRequest.refundAmount === undefined || returnRequest.refundAmount === null
                        ? 0
                        : Number(returnRequest.refundAmount)
                );
            if (currentCents > limit.capCents) {
                throw new ReturnError(
                    refundCapMessage(limit.capAmount),
                    400,
                    'REFUND_AMOUNT_EXCEEDS_CAP'
                );
            }
            return await handleRefundReturn({
                returnRequest,
                order,
                oldStatus,
                refundCents: currentCents,
                restock: chosenRestock,
                adminNotes,
                adminId: req.user.id,
                res
            });
        }

        const pendingRefund = await Refund.exists({
            return: returnRequest._id,
            status: 'pending'
        });
        if (pendingRefund || returnRequest.refundStatus === 'procesando') {
            throw new ReturnError(
                'Hay un reembolso pendiente de confirmar en Stripe. Inténtalo cuando termine.',
                409,
                'REFUND_PENDING'
            );
        }

        const now = new Date();
        const setFields = {};
        if (adminNotes) setFields.adminNotes = adminNotes;
        if (rejectReason) setFields.rejectReason = rejectReason;
        if (restock !== undefined) setFields.restock = restock;
        if (newRefundCents !== null) setFields.refundAmount = fromCents(newRefundCents);

        if (status === 'aprobada') {
            setFields.approvedAt = now;
            setFields.approvedBy = req.user.id;
        }
        if (status === 'recibida') {
            setFields['returnShipping.receivedAt'] = now;
        }
        if (status === 'rechazada') {
            setFields.rejectedAt = now;
            setFields.rejectedBy = req.user.id;
        }
        if (status === 'rechazada' || status === 'cancelada') {
            setFields.completedAt = now;
        }

        const updated = await Return.findOneAndUpdate(
            {
                _id: returnRequest._id,
                status: oldStatus,
                refundStatus: { $ne: 'procesando' },
                ...claimAvailableFilter()
            },
            {
                $set: { ...setFields, status },
                $push: {
                    statusHistory: {
                        status,
                        changedBy: req.user.id,
                        changedAt: now
                    }
                }
            },
            { new: true }
        )
            .populate('user', 'name email')
            .populate('order', 'orderNumber totalPrice');

        if (!updated) {
            const fresh = await Return.findById(returnRequest._id).select('status refundStatus');
            if (!fresh) {
                return res.status(404).json({ message: 'Devolución no encontrada' });
            }
            if (fresh.status !== oldStatus) {
                throw new ReturnError(
                    'No se puede cambiar la devolución a ese estado',
                    400,
                    'INVALID_TRANSITION'
                );
            }
            throw new ReturnError(
                'La devolución se está procesando. Inténtalo de nuevo.',
                409,
                'RETURN_IN_PROGRESS'
            );
        }

        await sendReturnStatusEmail(updated, status, {
            refundAmount: updated.refundAmount,
            refundMethod: updated.refundMethod,
            rejectReason,
            returnLabel: status === 'aprobada'
        });

        res.json({
            success: true,
            message: `Estado actualizado a ${status}`,
            return: updated
        });

    } catch (error) {
        return handleRouteError(res, error, 'Error actualizando devolución:');
    }
});

// @route   PUT /api/returns/admin/:id/inspection
// @desc    Registrar inspección de productos (Admin)
// @access  Admin
router.put('/admin/:id/inspection', [auth, adminAuth], async (req, res) => {
    try {
        const { condition, notes, images } = req.body || {};

        if (!isValidId(req.params.id)) {
            return res.status(404).json({ message: 'Devolución no encontrada' });
        }

        const returnRequest = await Return.findById(req.params.id);

        if (!returnRequest) {
            return res.status(404).json({ message: 'Devolución no encontrada' });
        }

        const currentStatus = returnRequest.status || 'pendiente';
        if (!canTransition(currentStatus, 'inspeccion')) {
            return res.status(400).json({
                message: 'Solo se puede pasar a inspección una devolución recibida'
            });
        }

        const now = new Date();
        const updated = await Return.findOneAndUpdate(
            {
                _id: returnRequest._id,
                status: currentStatus,
                refundStatus: { $ne: 'procesando' },
                ...claimAvailableFilter()
            },
            {
                $set: {
                    status: 'inspeccion',
                    inspection: {
                        inspectedBy: req.user.id,
                        inspectedAt: now,
                        condition,
                        notes,
                        images: images || []
                    }
                },
                $push: {
                    statusHistory: {
                        status: 'inspeccion',
                        changedBy: req.user.id,
                        changedAt: now
                    }
                }
            },
            { new: true }
        );

        if (!updated) {
            return res.status(400).json({
                message: 'Solo se puede pasar a inspección una devolución recibida'
            });
        }

        res.json({
            success: true,
            message: 'Inspección registrada',
            return: updated
        });

    } catch (error) {
        console.error('Error registrando inspección:', error);
        res.status(500).json({ message: 'Error del servidor' });
    }
});

// @route   DELETE /api/returns/:id
// @desc    Cancelar solicitud de devolución
// @access  Private
router.delete('/:id', auth, async (req, res) => {
    try {
        if (!isValidId(req.params.id)) {
            return res.status(404).json({ message: 'Devolución no encontrada' });
        }

        const returnRequest = await Return.findById(req.params.id);

        if (!returnRequest) {
            return res.status(404).json({ message: 'Devolución no encontrada' });
        }

        // Verificar propiedad
        if (returnRequest.user.toString() !== req.user.id && req.user.role !== 'admin') {
            return res.status(403).json({ message: 'No autorizado' });
        }

        // Solo se puede cancelar si está pendiente
        if (!canTransition(returnRequest.status || 'pendiente', 'cancelada')) {
            return res.status(400).json({
                message: 'Solo se pueden cancelar devoluciones pendientes'
            });
        }

        const updated = await Return.findOneAndUpdate(
            {
                _id: returnRequest._id,
                status: 'pendiente',
                refundStatus: { $ne: 'procesando' },
                ...claimAvailableFilter()
            },
            {
                $set: { status: 'cancelada', completedAt: new Date() },
                $push: {
                    statusHistory: {
                        status: 'cancelada',
                        changedBy: req.user.id,
                        changedAt: new Date()
                    }
                }
            },
            { new: true }
        );

        if (!updated) {
            return res.status(400).json({
                message: 'Solo se pueden cancelar devoluciones pendientes'
            });
        }

        res.json({
            success: true,
            message: 'Devolución cancelada'
        });

    } catch (error) {
        console.error('Error cancelando devolución:', error);
        res.status(500).json({ message: 'Error del servidor' });
    }
});

module.exports = router;
