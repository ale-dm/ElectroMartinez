const mongoose = require('mongoose');
const Order = require('../models/Order');
const Refund = require('../models/Refund');
const { fulfillPaidOrder } = require('./orderFulfillmentService');
const {
    releaseOrderReservation,
    markOrderReservationReleased
} = require('./reservationService');
const {
    recordRefund,
    getCommittedRefundState,
    createStripeRefundForOrder,
    finalizeOrderCancellation,
    processStripeRefundEvent
} = require('./refundService');

const PAID_EVENTS = new Set([
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded'
]);

const FAILED_EVENTS = new Set([
    'checkout.session.expired',
    'checkout.session.async_payment_failed'
]);

const REFUND_EVENTS = new Set([
    'refund.created',
    'refund.updated',
    'refund.failed',
    'charge.refund.updated'
]);

const markCheckoutOrderNotPaid = async (sessionId, eventType) => {
    const order = await Order.findOne({ stripeCheckoutSessionId: sessionId });
    if (!order) {
        console.error(`Aviso de Stripe ${eventType}: pedido inexistente para la sesión ${sessionId}`);
        return;
    }

    if (order.paymentStatus !== 'pagado') {
        // Primero se libera la reserva (idempotente); si falla, el aviso responde error y se reintenta.
        await releaseOrderReservation(order);
        await markOrderReservationReleased(order._id);
    }
};

const processStripeEvent = async (event) => {
    if (!event || typeof event !== 'object' || !event.type || !event.data || !event.data.object) {
        console.error('Aviso de Stripe sin formato válido');
        return { handled: false, reason: 'invalid_event' };
    }

    if (REFUND_EVENTS.has(event.type)) {
        await processStripeRefundEvent(event.data.object, event.type);
        return { handled: true, refund: true };
    }

    if (event.type === 'charge.refunded') {
        const charge = event.data.object;
        const embedded = charge && charge.refunds
            ? (Array.isArray(charge.refunds) ? charge.refunds : charge.refunds.data)
            : null;
        if (Array.isArray(embedded) && embedded.length > 0) {
            for (const refund of embedded) {
                await processStripeRefundEvent(
                    {
                        ...refund,
                        ...(refund.payment_intent || !charge.payment_intent
                            ? {}
                            : { payment_intent: charge.payment_intent })
                    },
                    event.type
                );
            }
        }
        return { handled: true, refund: true };
    }

    const session = event.data.object;
    const sessionId = typeof session.id === 'string' ? session.id : '';

    if (!sessionId) {
        console.error(`Aviso de Stripe ${event.type} sin identificador de sesión`);
        return { handled: false, reason: 'missing_session_id' };
    }

    if (FAILED_EVENTS.has(event.type)) {
        await markCheckoutOrderNotPaid(sessionId, event.type);
        return { handled: true, paid: false, reason: event.type };
    }

    if (!PAID_EVENTS.has(event.type)) {
        return { handled: false, reason: 'unhandled_event' };
    }

    // En pagos diferidos, checkout.session.completed puede llegar con payment_status 'unpaid'.
    if (session.payment_status !== 'paid') {
        console.warn(`Aviso de Stripe ${event.type} sin pago confirmado para la sesión ${sessionId}`);
        return { handled: true, paid: false, reason: 'not_paid' };
    }

    let order = await Order.findOne({ stripeCheckoutSessionId: sessionId });

    if (!order) {
        const metadataOrderId = session.metadata && typeof session.metadata.orderId === 'string'
            ? session.metadata.orderId
            : (typeof session.client_reference_id === 'string' ? session.client_reference_id : '');
        if (metadataOrderId && mongoose.Types.ObjectId.isValid(metadataOrderId)) {
            order = await Order.findOneAndUpdate(
                {
                    _id: metadataOrderId,
                    paymentFlow: 'stripe_checkout',
                    $or: [
                        { stripeCheckoutSessionId: { $exists: false } },
                        { stripeCheckoutSessionId: null }
                    ]
                },
                { $set: { stripeCheckoutSessionId: sessionId } },
                { new: true }
            );
        }
    }

    if (!order || order.paymentFlow !== 'stripe_checkout' || order.stripeCheckoutSessionId !== sessionId) {
        console.error(`Aviso de Stripe ${event.type}: pedido inexistente para la sesión ${sessionId}`);
        return { handled: true, paid: false, reason: 'order_not_found' };
    }

    const expectedCents = Math.round(Number(order.totalPrice) * 100);
    const receivedCents = Number(session.amount_total);
    const currency = typeof session.currency === 'string' ? session.currency.toLowerCase() : '';

    if (!Number.isFinite(receivedCents) || receivedCents !== expectedCents || currency !== 'eur') {
        console.error(
            `Aviso de Stripe ${event.type}: el importe no coincide para el pedido ${order._id} ` +
            `(esperado ${expectedCents}, recibido ${Number.isFinite(receivedCents) ? receivedCents : 'desconocido'}, moneda ${currency || 'desconocida'})`
        );
        return { handled: true, paid: false, reason: 'amount_mismatch' };
    }

    const paymentIntentId = typeof session.payment_intent === 'string'
        ? session.payment_intent
        : (session.payment_intent && typeof session.payment_intent.id === 'string'
            ? session.payment_intent.id
            : null);

    // Pedido ya cancelado: no se reactiva ni se finaliza; el cobro que llegue tarde se reembolsa.
    if (order.orderStatus === 'cancelado') {
        const cancelledPaymentUpdate = {
            paymentStatus: 'pagado',
            ...(order.paidAt ? {} : { paidAt: new Date() })
        };
        if (paymentIntentId) cancelledPaymentUpdate.stripePaymentIntentId = paymentIntentId;

        await Order.findOneAndUpdate(
            { _id: order._id, paymentStatus: { $ne: 'pagado' } },
            { $set: cancelledPaymentUpdate },
            { new: true }
        );

        const cancelledOrder = await Order.findById(order._id);
        if (!cancelledOrder) {
            return { handled: true, paid: false, reason: 'order_not_found' };
        }

        const state = await getCommittedRefundState(cancelledOrder._id);
        if (state.pendingCount > 0) {
            return { handled: true, paid: false, reason: 'refund_pending' };
        }

        const totalPaidCents = Math.max(0, Math.round(Number(cancelledOrder.totalPrice) * 100) || 0);
        const remainingCents = Math.max(0, totalPaidCents - state.committedCents);
        if (remainingCents > 0 && cancelledOrder.stripePaymentIntentId) {
            const failedCount = await Refund.countDocuments({
                order: cancelledOrder._id,
                purpose: 'order_cancel',
                status: { $in: ['failed', 'canceled'] }
            });
            const result = await createStripeRefundForOrder({
                order: cancelledOrder,
                amountCents: remainingCents,
                purpose: 'order_cancel',
                idempotencyKey: `cancelled-order-payment-refund-${cancelledOrder._id}-${failedCount}`
            });
            await recordRefund({
                refundId: result.refundId,
                orderId: cancelledOrder._id,
                amountCents: result.amountCents,
                status: result.status,
                purpose: 'order_cancel',
                paymentIntentId: cancelledOrder.stripePaymentIntentId
            });
            if (result.status === 'failed' || result.status === 'canceled') {
                throw new Error('No se ha podido reembolsar el pedido cancelado');
            }
            if (result.status === 'succeeded') {
                await finalizeOrderCancellation(cancelledOrder._id);
            }
        }

        return { handled: true, paid: false, reason: 'cancelled_order_refunded' };
    }

    const paymentUpdate = {
        paymentStatus: 'pagado',
        paidAt: new Date(),
        reservationStatus: 'confirmed'
    };
    if (paymentIntentId) paymentUpdate.stripePaymentIntentId = paymentIntentId;

    await Order.findOneAndUpdate(
        {
            _id: order._id,
            stripeCheckoutSessionId: sessionId,
            paymentStatus: { $ne: 'pagado' }
        },
        { $set: paymentUpdate },
        { new: true }
    );

    const paidOrder = await Order.findById(order._id);
    if (!paidOrder || paidOrder.paymentStatus !== 'pagado') {
        return { handled: true, paid: false, reason: 'not_paid' };
    }

    await fulfillPaidOrder(paidOrder._id);

    return { handled: true, paid: true, orderId: paidOrder._id.toString() };
};

module.exports = {
    processStripeEvent
};
