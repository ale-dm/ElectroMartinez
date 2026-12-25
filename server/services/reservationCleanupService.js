const Order = require('../models/Order');
const stripeService = require('./stripeService');
const { processStripeEvent } = require('./stripeWebhookService');
const {
    releaseOrderReservation,
    markOrderReservationReleased
} = require('./reservationService');

const RESERVATION_SWEEP_INTERVAL_MS = 60 * 1000;
let timer = null;
let sweeping = false;

const releaseExpiredOrder = async (order) => {
    await releaseOrderReservation(order);
    await markOrderReservationReleased(order._id);
};

const handlePaidSession = async (order, session) => {
    const result = await processStripeEvent({
        id: 'evt_reservation_cleanup',
        type: 'checkout.session.completed',
        data: {
            object: {
                ...session,
                id: order.stripeCheckoutSessionId
            }
        }
    });
    return result && result.paid ? 'paid' : 'skipped_paid_unhandled';
};

const reconcileReservationWithStripe = async (order) => {
    if (!order.stripeCheckoutSessionId) {
        // Sin sesión de Stripe no hay pago posible: el cliente nunca recibió el secret.
        await releaseExpiredOrder(order);
        return 'released_without_session';
    }

    let session;
    try {
        session = await stripeService.retrieveCheckoutSession(order.stripeCheckoutSessionId);
    } catch (error) {
        if (error instanceof stripeService.StripeConfigError) {
            return 'skipped_no_stripe';
        }
        console.error(
            'No se ha podido consultar la sesión de Stripe para liberar una reserva:',
            error && error.type ? error.type : 'stripe_error'
        );
        return 'skipped_stripe_error';
    }

    if (!session || typeof session !== 'object') {
        return 'skipped_stripe_error';
    }

    if (session.payment_status === 'paid') {
        return handlePaidSession(order, session);
    }

    const status = session.status || 'open';

    if (status === 'expired') {
        await releaseExpiredOrder(order);
        return 'released_expired_session';
    }

    if (status === 'complete') {
        // Pago diferido aún sin confirmar: no se libera a ciegas.
        return 'skipped_complete_unpaid';
    }

    if (status !== 'open') {
        return 'skipped_unknown_status';
    }

    try {
        await stripeService.expireCheckoutSession(order.stripeCheckoutSessionId);
        await releaseExpiredOrder(order);
        return 'released_expired_session';
    } catch (error) {
        if (error instanceof stripeService.StripeConfigError) {
            return 'skipped_no_stripe';
        }

        // Si ha fallado al caducar, se vuelve a preguntar a Stripe antes de decidir.
        let fresh;
        try {
            fresh = await stripeService.retrieveCheckoutSession(order.stripeCheckoutSessionId);
        } catch (retryError) {
            console.error(
                'No se ha podido confirmar el estado de la sesión de Stripe:',
                retryError && retryError.type ? retryError.type : 'stripe_error'
            );
            return 'skipped_stripe_error';
        }

        if (fresh && fresh.payment_status === 'paid') {
            return handlePaidSession(order, fresh);
        }
        if (fresh && fresh.status === 'expired') {
            await releaseExpiredOrder(order);
            return 'released_expired_session';
        }
        return 'skipped_stripe_error';
    }
};

/**
 * Recorre las reservas activas ya vencidas y las libera tras preguntar a Stripe.
 * Si Stripe no responde o no hay clave, deja la reserva para el siguiente intento.
 */
const releaseExpiredReservations = async ({ now = new Date() } = {}) => {
    if (sweeping) return [];
    sweeping = true;

    const results = [];
    try {
        const expiredOrders = await Order.find({
            paymentFlow: 'stripe_checkout',
            reservationStatus: 'active',
            paymentStatus: { $ne: 'pagado' },
            $or: [
                { reservedUntil: { $lte: now } },
                { paymentStatus: { $ne: 'pendiente' } }
            ]
        })
            .select('+reservationStatus +reservedUntil')
            .sort({ reservedUntil: 1 })
            .limit(100);

        for (const order of expiredOrders) {
            try {
                const outcome = await reconcileReservationWithStripe(order);
                results.push({ orderId: order._id.toString(), outcome });
            } catch (error) {
                console.error(
                    'Error al liberar una reserva vencida:',
                    error && error.name ? error.name : 'error'
                );
                results.push({ orderId: order._id.toString(), outcome: 'error' });
            }
        }
    } catch (error) {
        console.error(
            'Error al buscar reservas vencidas:',
            error && error.name ? error.name : 'error'
        );
    } finally {
        sweeping = false;
    }

    return results;
};

const startReservationCleanup = ({ intervalMs = RESERVATION_SWEEP_INTERVAL_MS } = {}) => {
    if (timer) return timer;

    const run = () => {
        releaseExpiredReservations().catch((error) => {
            console.error(
                'Error en la limpieza de reservas:',
                error && error.name ? error.name : 'error'
            );
        });
    };

    run();
    timer = setInterval(run, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    return timer;
};

const stopReservationCleanup = () => {
    if (timer) clearInterval(timer);
    timer = null;
};

module.exports = {
    RESERVATION_SWEEP_INTERVAL_MS,
    reconcileReservationWithStripe,
    releaseExpiredReservations,
    startReservationCleanup,
    stopReservationCleanup
};
