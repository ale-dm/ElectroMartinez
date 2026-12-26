const Order = require('../models/Order');
const Product = require('../models/Product');
const Coupon = require('../models/Coupon');
const User = require('../models/User');
const Notification = require('../models/Notification');
const emailService = require('./emailService');
const { nextInvoiceNumber } = require('./invoiceService');

const STALE_CLAIM_MS = 60 * 1000;

class FulfillmentIncompleteError extends Error {
    constructor(missing) {
        super(`Finalización incompleta: ${missing.join(', ')}`);
        this.name = 'FulfillmentIncompleteError';
        this.code = 'FULFILLMENT_INCOMPLETE';
        this.missing = missing;
    }
}

const hasNoInvoiceNumber = {
    $or: [
        { invoiceNumber: { $exists: false } },
        { invoiceNumber: null },
        { invoiceNumber: '' }
    ]
};

const ensureInvoiceNumber = async (order) => {
    if (order.invoiceNumber) return order.invoiceNumber;

    const staleBefore = new Date(Date.now() - STALE_CLAIM_MS);
    const claimed = await Order.findOneAndUpdate(
        {
            _id: order._id,
            paymentStatus: 'pagado',
            $and: [
                hasNoInvoiceNumber,
                {
                    $or: [
                        { invoiceClaimedAt: { $exists: false } },
                        { invoiceClaimedAt: null },
                        { invoiceClaimedAt: { $lt: staleBefore } }
                    ]
                }
            ]
        },
        { $set: { invoiceClaimedAt: new Date() } },
        { new: true }
    );

    // Otro aviso de la misma sesión ya está asignando la factura o se le asignó justo antes.
    if (!claimed) {
        const current = await Order.findById(order._id).select('invoiceNumber');
        return current ? current.invoiceNumber : null;
    }

    try {
        const invoiceNumber = await nextInvoiceNumber();
        await Order.findOneAndUpdate(
            {
                _id: order._id,
                paymentStatus: 'pagado',
                ...hasNoInvoiceNumber
            },
            {
                $set: { invoiceNumber },
                $unset: { invoiceClaimedAt: 1 }
            },
            { new: true }
        );
        const updated = await Order.findById(order._id).select('invoiceNumber');
        return updated ? updated.invoiceNumber : null;
    } catch (error) {
        await Order.updateOne(
            { _id: order._id, ...hasNoInvoiceNumber },
            { $unset: { invoiceClaimedAt: 1 } }
        ).catch(() => {});
        throw error;
    }
};

const adjustStockForOrder = async (orderId) => {
    const order = await Order.findById(orderId);
    if (!order || order.paymentStatus !== 'pagado') return;

    for (const item of order.items) {
        if (item.stockStatus === 'done' || item.stockStatus === 'insufficient') continue;

        // Si el pedido apartó existencias al empezar a pagar, la cantidad ya se restó entonces:
        // se cambia el marcador de reserva por el de descuento sin volver a restar.
        const convertedReservation = await Product.findOneAndUpdate(
            {
                _id: item.product,
                reservedOrderIds: orderId
            },
            {
                $pull: { reservedOrderIds: orderId },
                $addToSet: { stockDiscountedOrderIds: orderId }
            },
            { new: true }
        );

        if (convertedReservation) {
            await Order.updateOne(
                { _id: orderId, items: { $elemMatch: { product: item.product } } },
                { $set: { 'items.$.stockStatus': 'done' } }
            );
            continue;
        }

        // Atómico en el producto: solo resta y anota el pedido si este pedido aún no lo hizo.
        // Si el proceso muere después, el reintento ve el pedido anotado y no vuelve a restar.
        const updatedProduct = await Product.findOneAndUpdate(
            {
                _id: item.product,
                quantity: { $gte: item.quantity },
                stockDiscountedOrderIds: { $ne: orderId }
            },
            {
                $inc: { quantity: -item.quantity },
                $addToSet: { stockDiscountedOrderIds: orderId }
            },
            { new: true }
        );

        if (updatedProduct) {
            await Order.updateOne(
                { _id: orderId, items: { $elemMatch: { product: item.product } } },
                { $set: { 'items.$.stockStatus': 'done' } }
            );
            continue;
        }

        const product = await Product.findById(item.product)
            .select('+stockDiscountedOrderIds +reservedOrderIds quantity');
        const alreadyDiscounted = Boolean(
            product &&
            Array.isArray(product.stockDiscountedOrderIds) &&
            product.stockDiscountedOrderIds.some((id) => String(id) === String(orderId))
        );

        // Reintento de un pedido ya descontado (aunque el producto se haya quedado a 0): no es falta de existencias.
        if (alreadyDiscounted) {
            await Order.updateOne(
                { _id: orderId, items: { $elemMatch: { product: item.product } } },
                { $set: { 'items.$.stockStatus': 'done' } }
            );
            continue;
        }

        const rawAvailable = product ? Number(product.quantity) : 0;
        const available = Number.isFinite(rawAvailable)
            ? Math.max(0, Math.floor(rawAvailable))
            : 0;

        await Order.updateOne(
            { _id: orderId, items: { $elemMatch: { product: item.product } } },
            { $set: { 'items.$.stockStatus': 'insufficient' } }
        );
        await Order.updateOne(
            { _id: orderId },
            {
                $set: { stockShortage: true },
                $addToSet: {
                    stockShortageItems: {
                        product: item.product,
                        name: item.name,
                        requested: item.quantity,
                        available
                    }
                }
            }
        );
    }
};

const countCouponUse = async (order) => {
    if (!order.coupon || !order.coupon.code) return;

    const code = String(order.coupon.code).trim().toUpperCase();
    if (!code) return;

    // Si el uso estaba apartado por la reserva, ya se sumó en usedCount: solo se confirma
    // el pedido como contado, sin sumar otra vez.
    const convertedReservation = await Coupon.findOneAndUpdate(
        { code, reservedOrderIds: order._id },
        {
            $pull: { reservedOrderIds: order._id },
            $addToSet: { countedOrderIds: order._id }
        },
        { new: true }
    );
    if (convertedReservation) return;

    // Atómico: solo suma si este pedido no estaba ya en la lista de pedidos contados.
    await Coupon.updateOne(
        { code, countedOrderIds: { $ne: order._id } },
        {
            $inc: { usedCount: 1 },
            $addToSet: { countedOrderIds: order._id }
        }
    );
};

const createPaidOrderNotificationOnce = async (order) => {
    try {
        await Notification.create({
            user: order.user,
            type: 'order_status',
            title: '✅ Pedido confirmado',
            message: `Tu pedido ${order.orderNumber} ha sido creado correctamente. Total: ${Number(order.totalPrice).toFixed(2)}€`,
            link: '/dashboard/user',
            relatedOrder: order._id,
            dedupeKey: `order-paid:${order._id}`
        });
    } catch (error) {
        // El índice único de dedupeKey garantiza un solo aviso aunque el aviso de Stripe se repita.
        if (error && error.code === 11000) return;
        throw error;
    }
};

const sendConfirmationEmailOnce = async (orderId) => {
    const staleBefore = new Date(Date.now() - STALE_CLAIM_MS);
    // Un envío que se quedó "claimed" por un fallo anterior puede reintentarse.
    await Order.updateOne(
        {
            _id: orderId,
            paymentStatus: 'pagado',
            confirmationEmailStatus: 'claimed',
            confirmationEmailClaimedAt: { $lt: staleBefore }
        },
        {
            $set: { confirmationEmailStatus: 'failed' },
            $unset: { confirmationEmailClaimedAt: 1 }
        }
    );

    const claimed = await Order.findOneAndUpdate(
        {
            _id: orderId,
            paymentStatus: 'pagado',
            $or: [
                { confirmationEmailStatus: { $exists: false } },
                { confirmationEmailStatus: null },
                { confirmationEmailStatus: { $in: ['pending', 'failed'] } }
            ]
        },
        {
            $set: {
                confirmationEmailStatus: 'claimed',
                confirmationEmailClaimedAt: new Date()
            }
        },
        { new: true }
    );

    if (!claimed) return;

    try {
        const user = await User.findById(claimed.user).select('name email');
        const recipientName = (user && user.name) || claimed.shippingAddress?.fullName || 'Cliente';
        const recipientEmail = (user && user.email) || claimed.shippingAddress?.email;

        if (!recipientEmail) {
            await Order.updateOne(
                { _id: orderId },
                { $set: { confirmationEmailStatus: 'failed' }, $unset: { confirmationEmailClaimedAt: 1 } }
            );
            return;
        }

        const emailData = {
            orderNumber: claimed.orderNumber,
            products: claimed.items.map((item) => ({
                name: item.name,
                quantity: item.quantity,
                price: item.price
            })),
            totalPrice: claimed.totalPrice,
            itemsPrice: claimed.itemsPrice,
            discountAmount: claimed.discountAmount,
            shippingPrice: claimed.shippingPrice,
            taxPrice: claimed.taxPrice,
            pricingVersion: claimed.pricingVersion,
            shippingAddress: claimed.shippingAddress,
            paymentMethod: claimed.paymentMethod
        };

        const email = emailService.orderConfirmationEmail(recipientName, recipientEmail, emailData);
        const result = await emailService.sendEmail(email);

        if (result && result.success) {
            await Order.updateOne(
                { _id: orderId },
                {
                    $set: {
                        confirmationEmailStatus: 'sent',
                        confirmationEmailSentAt: new Date()
                    },
                    $unset: { confirmationEmailClaimedAt: 1 }
                }
            );
        } else {
            await Order.updateOne(
                { _id: orderId },
                { $set: { confirmationEmailStatus: 'failed' }, $unset: { confirmationEmailClaimedAt: 1 } }
            );
        }
    } catch (error) {
        await Order.updateOne(
            { _id: orderId },
            { $set: { confirmationEmailStatus: 'failed' }, $unset: { confirmationEmailClaimedAt: 1 } }
        );
        // Un fallo del correo no debe romper el aviso de pago ni repetir el correo al reintentar.
        console.error(
            'Error enviando el correo de confirmación del pedido:',
            orderId.toString(),
            error && error.name ? error.name : 'error'
        );
    }
};

const fulfillPaidOrder = async (orderId) => {
    const order = await Order.findById(orderId);
    if (!order || order.paymentStatus !== 'pagado') return null;

    await ensureInvoiceNumber(order);
    await adjustStockForOrder(orderId);
    await countCouponUse(order);
    await createPaidOrderNotificationOnce(order);
    await sendConfirmationEmailOnce(orderId);

    const freshOrder = await Order.findById(orderId);
    if (!freshOrder || freshOrder.paymentStatus !== 'pagado') return null;

    const missing = [];
    if (!freshOrder.invoiceNumber) missing.push('invoice');

    const stockIncomplete = freshOrder.items.some(
        (item) => item.stockStatus !== 'done' && item.stockStatus !== 'insufficient'
    );
    if (stockIncomplete) missing.push('stock');

    if (freshOrder.coupon && freshOrder.coupon.code) {
        const code = String(freshOrder.coupon.code).trim().toUpperCase();
        if (!code) {
            missing.push('coupon');
        } else {
            const couponExists = await Coupon.exists({ code });
            // Un cupón borrado tras pagar no puede bloquear la finalización para siempre.
            if (couponExists) {
                const counted = await Coupon.exists({ code, countedOrderIds: freshOrder._id });
                if (!counted) missing.push('coupon');
            }
        }
    }

    // Si otro proceso tiene el correo reservado, no se da por terminado; un correo fallido sí.
    if (!freshOrder.confirmationEmailStatus || freshOrder.confirmationEmailStatus === 'claimed') {
        missing.push('email');
    }

    if (missing.length > 0) {
        throw new FulfillmentIncompleteError(missing);
    }

    return Order.findOneAndUpdate(
        { _id: orderId, paymentStatus: 'pagado' },
        { $set: { fulfilledAt: new Date() } },
        { new: true }
    );
};

module.exports = {
    FulfillmentIncompleteError,
    fulfillPaidOrder,
    ensureInvoiceNumber,
    adjustStockForOrder,
    countCouponUse,
    createPaidOrderNotificationOnce,
    sendConfirmationEmailOnce
};
