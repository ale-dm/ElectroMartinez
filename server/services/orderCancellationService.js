const Order = require('../models/Order');
const Refund = require('../models/Refund');
const stripeService = require('./stripeService');
const { reconcileReservationWithStripe } = require('./reservationCleanupService');
const { toCents } = require('./pricingService');
const {
    RefundError,
    newClaimToken,
    claimOrderOperation,
    releaseOrderOperation,
    recordRefund,
    getCommittedRefundState,
    createStripeRefundForOrder,
    finalizeOrderCancellation
} = require('./refundService');

const INTERNAL_ORDER_FIELDS = '+reservationStatus +reservedUntil +stripeCheckoutClientSecret +stripeCheckoutExpiresAt +reservationPreparedAt +refundClaimedAt +refundClaimToken';

class OrderCancelError extends Error {
    constructor(message, status = 400, code = null) {
        super(message);
        this.name = 'OrderCancelError';
        this.status = status;
        this.code = code;
    }
}

const alreadyCancelledResult = async (orderId) => {
    const current = await Order.findById(orderId);
    if (!current) return null;
    if (current.cancelledAt) {
        // Repite la liberación y la reposición de forma idempotente si lo canceló este código.
        const finalized = await finalizeOrderCancellation(orderId);
        return { order: finalized.order, changed: false, alreadyCancelled: true };
    }
    return { order: current, changed: false, alreadyCancelled: true };
};

const cancelOrder = async (orderId) => {
    const initial = await Order.findById(orderId);
    if (!initial) {
        throw new OrderCancelError('Pedido no encontrado', 404, 'ORDER_NOT_FOUND');
    }
    if (initial.orderStatus === 'cancelado') {
        return alreadyCancelledResult(orderId);
    }

    const token = newClaimToken();
    const claimed = await claimOrderOperation(orderId, token);
    if (!claimed) {
        const fresh = await Order.findById(orderId);
        if (fresh && fresh.orderStatus === 'cancelado') {
            return alreadyCancelledResult(orderId);
        }
        throw new OrderCancelError(
            'Hay otra operación en curso para este pedido. Inténtalo de nuevo.',
            409,
            'ORDER_IN_PROGRESS'
        );
    }

    try {
        let order = await Order.findById(orderId).select(INTERNAL_ORDER_FIELDS);
        if (!order) {
            throw new OrderCancelError('Pedido no encontrado', 404, 'ORDER_NOT_FOUND');
        }
        if (order.orderStatus === 'cancelado') {
            return alreadyCancelledResult(orderId);
        }

        const isCheckout = order.paymentFlow === 'stripe_checkout';

        if (isCheckout && order.paymentStatus !== 'pagado') {
            // Si la reserva ya estaba liberada no hay nada más que expirar ni que reponer.
            if (order.reservationStatus === 'released') {
                const finalized = await finalizeOrderCancellation(orderId);
                return { order: finalized.order, changed: finalized.changed };
            }

            let outcome;
            try {
                outcome = await reconcileReservationWithStripe(order);
            } catch (error) {
                throw new OrderCancelError(
                    'No se ha podido comprobar el pago con Stripe. Inténtalo de nuevo.',
                    503,
                    'PAYMENT_STATE_UNKNOWN'
                );
            }

            const fresh = await Order.findById(orderId).select(INTERNAL_ORDER_FIELDS);
            if (fresh && fresh.paymentStatus === 'pagado') {
                // La sesión ya estaba cobrada: se trata como pedido pagado (reembolso y reposición).
                order = fresh;
            } else {
                if (outcome === 'skipped_complete_unpaid') {
                    throw new OrderCancelError(
                        'El pago está en curso y no se puede anular todavía. Inténtalo de nuevo.',
                        409,
                        'PAYMENT_IN_PROGRESS'
                    );
                }
                if (outcome === 'paid' || outcome === 'skipped_paid_unhandled') {
                    throw new OrderCancelError(
                        'No se ha podido confirmar el estado del pago. Inténtalo de nuevo.',
                        409,
                        'PAYMENT_STATE_UNKNOWN'
                    );
                }
                if (typeof outcome !== 'string' || !outcome.startsWith('released_')) {
                    throw new OrderCancelError(
                        'No se ha podido comprobar el pago con Stripe. Inténtalo de nuevo.',
                        503,
                        'PAYMENT_STATE_UNKNOWN'
                    );
                }
                const finalized = await finalizeOrderCancellation(orderId);
                return { order: finalized.order, changed: finalized.changed };
            }
        }

        if (order.paymentStatus === 'pagado') {
            const hasStripeCharge = (
                order.paymentFlow === 'stripe_checkout' &&
                Boolean(order.stripePaymentIntentId)
            );

            if (!hasStripeCharge) {
                const warning = 'Este pedido no tiene cobro en Stripe. Se cancela sin reembolso automático: devuelve el dinero a mano.';
                const finalized = await finalizeOrderCancellation(orderId);
                return {
                    order: finalized.order,
                    changed: finalized.changed,
                    manualRefund: true,
                    warning
                };
            }

            const state = await getCommittedRefundState(orderId);
            if (state.pendingCount > 0) {
                const pendingCancelRefund = await Refund.findOne({
                    order: orderId,
                    purpose: 'order_cancel',
                    status: 'pending'
                });
                if (pendingCancelRefund) {
                    return {
                        order: await Order.findById(orderId),
                        changed: false,
                        refundPending: true,
                        refundedCents: Math.round(Number(pendingCancelRefund.amount) * 100)
                    };
                }
                throw new OrderCancelError(
                    'Hay un reembolso pendiente de confirmar en Stripe. Inténtalo cuando termine.',
                    409,
                    'REFUND_PENDING'
                );
            }

            const totalPaidCents = Math.max(0, toCents(order.totalPrice) || 0);
            const remainingCents = Math.max(0, totalPaidCents - state.committedCents);
            let refundedCents = 0;

            if (remainingCents > 0) {
                const failedCount = await Refund.countDocuments({
                    order: orderId,
                    purpose: 'order_cancel',
                    status: { $in: ['failed', 'canceled'] }
                });
                const idempotencyKey = `order-cancel-refund-${orderId}-${failedCount}`;

                let result;
                try {
                    result = await createStripeRefundForOrder({
                        order,
                        amountCents: remainingCents,
                        purpose: 'order_cancel',
                        idempotencyKey
                    });
                } catch (error) {
                    if (error instanceof stripeService.StripeConfigError) {
                        throw new OrderCancelError(error.message, 503, error.code);
                    }
                    if (error instanceof RefundError) {
                        throw new OrderCancelError(error.message, error.status, error.code);
                    }
                    throw new OrderCancelError(
                        'No se ha podido completar el reembolso. No se ha cancelado el pedido.',
                        502,
                        'REFUND_FAILED'
                    );
                }

                await recordRefund({
                    refundId: result.refundId,
                    orderId: order._id,
                    amountCents: result.amountCents,
                    status: result.status,
                    purpose: 'order_cancel',
                    paymentIntentId: order.stripePaymentIntentId
                });
                refundedCents = result.amountCents;

                if (result.status === 'failed' || result.status === 'canceled') {
                    const freshOrder = await Order.findById(orderId);
                    if (freshOrder && freshOrder.orderStatus === 'cancelado') {
                        return { order: freshOrder, changed: false, refundedCents };
                    }
                    throw new OrderCancelError(
                        'No se ha podido completar el reembolso. No se ha cancelado el pedido.',
                        502,
                        'REFUND_FAILED'
                    );
                }
                if (result.status === 'pending') {
                    const freshOrder = await Order.findById(orderId);
                    if (freshOrder && freshOrder.orderStatus === 'cancelado') {
                        return { order: freshOrder, changed: false, refundedCents };
                    }
                    return {
                        order: freshOrder || await Order.findById(orderId),
                        changed: false,
                        refundPending: true,
                        refundedCents
                    };
                }
            }

            const finalized = await finalizeOrderCancellation(orderId);
            return {
                order: finalized.order,
                changed: finalized.changed,
                refundedCents
            };
        }

        const finalized = await finalizeOrderCancellation(orderId);
        return { order: finalized.order, changed: finalized.changed };
    } finally {
        await releaseOrderOperation(orderId, token);
    }
};

module.exports = {
    OrderCancelError,
    cancelOrder
};
