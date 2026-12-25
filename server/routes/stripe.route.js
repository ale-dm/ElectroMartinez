const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const Order = require('../models/Order');
const stripeService = require('../services/stripeService');
const {
    STRIPE_MINIMUM_CENTS,
    PricingError,
    matchesExpectedTotal,
    normalizeCouponCode,
    parseRequestedItems,
    resolveCartQuote
} = require('../services/pricingService');
const {
    CHECKOUT_SESSION_TTL_SECONDS,
    buildCheckoutSessionExpiresAt,
    buildReservedUntil,
    reserveOrderReservation,
    releaseOrderReservation,
    markOrderReservationReleased
} = require('../services/reservationService');

const SHIPPING_REQUIRED_FIELDS = ['fullName', 'address', 'city', 'postalCode', 'phone', 'email'];
const CHECKOUT_ORDER_INTERNAL_FIELDS = '+reservationStatus +reservedUntil +stripeCheckoutClientSecret +stripeCheckoutExpiresAt';
const ADDRESS_COMPARE_FIELDS = [...SHIPPING_REQUIRED_FIELDS, 'country', 'notes'];

const cents = (value) => Math.round(Number(value) * 100);

const itemsMapFromRequested = (requested) => {
    const map = new Map();
    for (const line of requested) {
        map.set(String(line.product), Number(line.quantity));
    }
    return map;
};

const itemsMapFromOrder = (order) => {
    const map = new Map();
    for (const item of order.items || []) {
        const productId = item.product && item.product._id ? item.product._id : item.product;
        const key = String(productId);
        map.set(key, (map.get(key) || 0) + Number(item.quantity));
    }
    return map;
};

const mapsMatch = (left, right) => {
    if (left.size !== right.size) return false;
    for (const [key, value] of left.entries()) {
        if (right.get(key) !== value) return false;
    }
    return true;
};

const addressMatchesOrder = (address, order) => {
    const orderAddress = order.shippingAddress || {};
    for (const field of ADDRESS_COMPARE_FIELDS) {
        const left = String(address[field] || '').trim();
        const right = String(orderAddress[field] || '').trim();
        if (left !== right) return false;
    }
    return true;
};

const cartMatchesOrder = (requested, couponCode, address, order) => (
    mapsMatch(itemsMapFromRequested(requested), itemsMapFromOrder(order)) &&
    normalizeCouponCode(couponCode) === normalizeCouponCode(order.coupon && order.coupon.code) &&
    addressMatchesOrder(address, order)
);

const orderMatchesBreakdown = (order, breakdown) => {
    if (!Array.isArray(order.items) || order.items.length !== breakdown.lines.length) return false;
    const lines = new Map(breakdown.lines.map((line) => [line.product, line]));
    for (const item of order.items) {
        const productId = item.product && item.product._id ? item.product._id : item.product;
        const line = lines.get(String(productId));
        if (!line) return false;
        if (Number(item.quantity) !== line.quantity) return false;
        if (cents(item.price) !== line.unitPriceCents) return false;
    }
    return (
        cents(order.totalPrice) === breakdown.totalCents &&
        cents(order.itemsPrice) === breakdown.itemsPriceCents &&
        cents(order.discountAmount) === breakdown.discountAmountCents
    );
};

const expireSessionBestEffort = async (sessionId) => {
    if (!sessionId) return;
    try {
        await stripeService.expireCheckoutSession(sessionId);
    } catch (error) {
        if (error instanceof stripeService.StripeConfigError) return;
        const code = error && (error.code || error.type) ? (error.code || error.type) : 'stripe_error';
        console.warn('No se ha podido caducar una sesión de Stripe:', code);
    }
};

const normalizeShippingAddress = (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new PricingError('La dirección de envío no es válida', 400, 'INVALID_SHIPPING_ADDRESS');
    }

    const address = {};
    for (const field of SHIPPING_REQUIRED_FIELDS) {
        const value = input[field];
        if (typeof value !== 'string' || !value.trim()) {
            throw new PricingError('La dirección de envío no es válida', 400, 'INVALID_SHIPPING_ADDRESS');
        }
        address[field] = value.trim();
    }

    address.country = typeof input.country === 'string' && input.country.trim()
        ? input.country.trim()
        : 'España';

    if (input.notes !== undefined && input.notes !== null) {
        if (typeof input.notes !== 'string') {
            throw new PricingError('La dirección de envío no es válida', 400, 'INVALID_SHIPPING_ADDRESS');
        }
        if (input.notes.trim()) address.notes = input.notes.trim();
    }

    return address;
};

// @route   POST api/stripe/create-payment-intent
// @desc    Create payment intent for specific payment method (flujo anterior; se elimina en #40)
// @access  Private
router.post('/create-payment-intent', auth, async (req, res) => {
    try {
        const { items, couponCode, paymentMethodType, expectedTotal } = req.body || {};
        const { breakdown } = await resolveCartQuote({ items, couponCode });

        if (!matchesExpectedTotal(expectedTotal, breakdown)) {
            return res.status(409).json({
                code: 'TOTAL_CHANGED',
                msg: 'Los precios o el total han cambiado. Revisa el resumen antes de pagar.',
                breakdown
            });
        }

        if (breakdown.totalCents < STRIPE_MINIMUM_CENTS) {
            return res.status(400).json({
                code: 'BELOW_STRIPE_MINIMUM',
                msg: `El importe total (${breakdown.totalPrice.toFixed(2)}€) es inferior al mínimo que admite Stripe (0,50€). Revisa el cupón o elige otro método de pago.`,
                breakdown
            });
        }

        // Mapeo de tipos de pago específicos
        const paymentMethodTypesMap = {
            'card': ['card'],
            'paypal': ['paypal'],
            'revolut_pay': ['revolut_pay'],
            'google_pay': ['card'],
            'apple_pay': ['card']
        };

        const paymentMethods = paymentMethodTypesMap[paymentMethodType] || ['card'];
        const stripe = stripeService.getStripeClient();

        // Crear Payment Intent con el importe calculado por el servidor
        const paymentIntent = await stripe.paymentIntents.create({
            amount: breakdown.totalCents,
            currency: 'eur',
            payment_method_types: paymentMethods,
            metadata: {
                userId: req.user.id,
                paymentMethodType: paymentMethodType || 'card'
            }
        });

        res.json({
            clientSecret: paymentIntent.client_secret,
            paymentIntentId: paymentIntent.id,
            amount: breakdown.totalCents,
            totalPrice: breakdown.totalPrice,
            breakdown
        });
    } catch (error) {
        if (error instanceof PricingError) {
            return res.status(error.status).json({
                ...(error.code ? { code: error.code } : {}),
                msg: error.message
            });
        }
        if (error instanceof stripeService.StripeConfigError) {
            console.error('Stripe no disponible:', error.code);
            return res.status(503).json({
                code: error.code,
                msg: error.message
            });
        }
        console.error('Error creating payment intent:', error && error.type ? error.type : 'stripe_error');
        res.status(500).json({ msg: 'Error al crear payment intent' });
    }
});

// @route   POST api/stripe/create-checkout-session
// @desc    Aparta existencias y cupón, crea el pedido pendiente y una sesión de Stripe Checkout incrustada
// @access  Private
router.post('/create-checkout-session', auth, async (req, res) => {
    try {
        const { items, couponCode, expectedTotal, shippingAddress } = req.body || {};

        const address = normalizeShippingAddress(shippingAddress);
        // Rechaza claves reales antes de crear o tocar nada.
        stripeService.assertTestStripeKey();

        const now = new Date();
        const requested = parseRequestedItems(items);

        let existing = await Order.findOne({
            user: req.user.id,
            paymentFlow: 'stripe_checkout',
            paymentStatus: 'pendiente',
            reservationStatus: 'active'
        })
            .sort({ createdAt: -1 })
            .select(CHECKOUT_ORDER_INTERNAL_FIELDS);

        let ownReservation = null;
        if (existing) {
            if (cartMatchesOrder(requested, couponCode, address, existing)) {
                ownReservation = {
                    items: existing.items,
                    couponCode: existing.coupon && existing.coupon.code
                };
            } else {
                await releaseExistingOrderDueToChange(existing);
                existing = null;
            }
        }

        const { breakdown, items: resolvedItems, coupon } = await resolveCartQuote({
            items,
            couponCode,
            now,
            ownReservation
        });

        if (
            normalizeCouponCode(couponCode) &&
            breakdown.coupon &&
            !breakdown.coupon.applied &&
            breakdown.coupon.reason === 'exhausted'
        ) {
            if (existing && ownReservation) {
                await releaseExistingOrderDueToChange(existing);
            }
            throw new PricingError('Este cupón ha alcanzado su límite de uso', 400, 'COUPON_EXHAUSTED');
        }

        if (!matchesExpectedTotal(expectedTotal, breakdown)) {
            if (existing && ownReservation) {
                await releaseExistingOrderDueToChange(existing);
            }
            return res.status(409).json({
                code: 'TOTAL_CHANGED',
                msg: 'Los precios o el total han cambiado. Revisa el resumen antes de pagar.',
                breakdown
            });
        }

        if (breakdown.totalCents < STRIPE_MINIMUM_CENTS) {
            if (existing && ownReservation) {
                await releaseExistingOrderDueToChange(existing);
            }
            return res.status(400).json({
                code: 'BELOW_STRIPE_MINIMUM',
                msg: `El importe total (${breakdown.totalPrice.toFixed(2)}€) es inferior al mínimo que admite Stripe (0,50€). Revisa el cupón o elige otro método de pago.`,
                breakdown
            });
        }

        if (existing && ownReservation && !orderMatchesBreakdown(existing, breakdown)) {
            await releaseExistingOrderDueToChange(existing);
            existing = null;
            ownReservation = null;
        }

        // Reintento con el mismo carrito: se reutiliza pedido y reserva, sin apartar dos veces.
        if (existing && ownReservation) {
            const sessionExpiresAtMs = existing.stripeCheckoutExpiresAt
                ? new Date(existing.stripeCheckoutExpiresAt).getTime()
                : 0;
            const canReuseSession = Boolean(
                existing.stripeCheckoutSessionId &&
                existing.stripeCheckoutClientSecret &&
                sessionExpiresAtMs > Date.now() + 30 * 1000
            );

            if (canReuseSession) {
                return res.json({
                    clientSecret: existing.stripeCheckoutClientSecret,
                    sessionId: existing.stripeCheckoutSessionId,
                    orderId: existing._id,
                    orderNumber: existing.orderNumber,
                    amount: breakdown.totalCents,
                    totalPrice: breakdown.totalPrice,
                    breakdown
                });
            }

            if (existing.stripeCheckoutSessionId) {
                // La sesión anterior ya no sirve: se libera y se crea un pedido nuevo para no
                // pisar su identificador y no perder un aviso de pago antiguo que llegue tarde.
                await releaseExistingOrderDueToChange(existing);
                existing = null;
                ownReservation = null;
            } else {
                // Quedó reserva activa sin sesión (fallo a medias): se crea la sesión para el mismo pedido.
                try {
                    const session = await createStripeSessionForOrder({
                        order: existing,
                        breakdown,
                        address,
                        userId: req.user.id,
                        now
                    });
                    if (!session || !session.id || !session.client_secret) {
                        throw new Error('Stripe no devolvió la sesión de pago');
                    }

                    const sessionExpiresAt = typeof session.expires_at === 'number'
                        ? new Date(session.expires_at * 1000)
                        : new Date(now.getTime() + CHECKOUT_SESSION_TTL_SECONDS * 1000);
                    const reservedUntil = new Date(Math.max(
                        existing.reservedUntil ? new Date(existing.reservedUntil).getTime() : 0,
                        sessionExpiresAt.getTime() + 60 * 1000
                    ));

                    await Order.updateOne(
                        { _id: existing._id },
                        {
                            $set: {
                                stripeCheckoutSessionId: session.id,
                                stripeCheckoutClientSecret: session.client_secret,
                                stripeCheckoutExpiresAt: sessionExpiresAt,
                                reservedUntil,
                                reservationStatus: 'active'
                            }
                        }
                    );

                    return res.json({
                        clientSecret: session.client_secret,
                        sessionId: session.id,
                        orderId: existing._id,
                        orderNumber: existing.orderNumber,
                        amount: breakdown.totalCents,
                        totalPrice: breakdown.totalPrice,
                        breakdown
                    });
                } catch (error) {
                    await releaseAndDeleteFailedOrder(existing);
                    if (error instanceof stripeService.StripeConfigError) {
                        console.error('Stripe no disponible:', error.code);
                        return res.status(503).json({ code: error.code, msg: error.message });
                    }
                    console.error(
                        'Error al crear la sesión de pago de Stripe:',
                        error && error.type ? error.type : 'stripe_error'
                    );
                    return res.status(502).json({
                        msg: 'No se ha podido iniciar el pago. Inténtalo de nuevo.'
                    });
                }
            }
        }

        const lineByProduct = new Map(breakdown.lines.map((line) => [line.product, line]));
        const orderItems = resolvedItems.map(({ product, quantity }) => {
            const line = lineByProduct.get(String(product._id));
            return {
                product: product._id,
                name: product.name,
                quantity,
                price: line.unitPrice,
                image: product.images && product.images.length > 0 ? product.images[0].url : null,
                stockStatus: 'pending'
            };
        });

        const couponApplied = Boolean(breakdown.coupon && breakdown.coupon.applied && coupon);
        const couponData = couponApplied
            ? { code: coupon.code, discount: coupon.discount, type: coupon.type }
            : null;

        const orderData = {
            user: req.user.id,
            items: orderItems,
            shippingAddress: address,
            paymentMethod: 'tarjeta',
            paymentFlow: 'stripe_checkout',
            paymentStatus: 'pendiente',
            discountAmount: breakdown.discountAmount,
            itemsPrice: breakdown.itemsPrice,
            shippingPrice: breakdown.shippingPrice,
            taxPrice: breakdown.taxPrice,
            totalPrice: breakdown.totalPrice,
            pricingVersion: 2,
            reservationStatus: 'active',
            reservedUntil: buildReservedUntil(now.getTime())
        };

        if (couponData) orderData.coupon = couponData;

        const order = new Order(orderData);
        await order.save();

        try {
            await reserveOrderReservation(order);
        } catch (error) {
            if (!error || !error.rollbackFailed) {
                await Order.deleteOne({ _id: order._id }).catch(() => {});
            }
            throw error;
        }

        try {
            const session = await createStripeSessionForOrder({
                order,
                breakdown,
                address,
                userId: req.user.id,
                now
            });
            if (!session || !session.id || !session.client_secret) {
                throw new Error('Stripe no devolvió la sesión de pago');
            }

            const sessionExpiresAt = typeof session.expires_at === 'number'
                ? new Date(session.expires_at * 1000)
                : new Date(now.getTime() + CHECKOUT_SESSION_TTL_SECONDS * 1000);
            const reservedUntil = new Date(Math.max(
                order.reservedUntil.getTime(),
                sessionExpiresAt.getTime() + 60 * 1000
            ));

            await Order.updateOne(
                { _id: order._id },
                {
                    $set: {
                        stripeCheckoutSessionId: session.id,
                        stripeCheckoutClientSecret: session.client_secret,
                        stripeCheckoutExpiresAt: sessionExpiresAt,
                        reservedUntil
                    }
                }
            );
            order.stripeCheckoutSessionId = session.id;

            return res.json({
                clientSecret: session.client_secret,
                sessionId: session.id,
                orderId: order._id,
                orderNumber: order.orderNumber,
                amount: breakdown.totalCents,
                totalPrice: breakdown.totalPrice,
                breakdown
            });
        } catch (error) {
            // Si Stripe falla no queda un pedido pendiente huérfano ni existencias apartadas.
            await releaseAndDeleteFailedOrder(order);

            if (error instanceof stripeService.StripeConfigError) {
                console.error('Stripe no disponible:', error.code);
                return res.status(503).json({
                    code: error.code,
                    msg: error.message
                });
            }

            console.error(
                'Error al crear la sesión de pago de Stripe:',
                error && error.type ? error.type : 'stripe_error'
            );
            return res.status(502).json({
                msg: 'No se ha podido iniciar el pago. Inténtalo de nuevo.'
            });
        }
    } catch (error) {
        if (error instanceof PricingError) {
            return res.status(error.status).json({
                ...(error.code ? { code: error.code } : {}),
                msg: error.message
            });
        }
        if (error instanceof stripeService.StripeConfigError) {
            console.error('Stripe no disponible:', error.code);
            return res.status(503).json({
                code: error.code,
                msg: error.message
            });
        }
        console.error('Error al preparar el pago:', error && error.name ? error.name : 'error');
        res.status(500).json({ msg: 'Error al preparar el pago' });
    }
});

const createStripeSessionForOrder = ({ order, breakdown, address, userId, now }) => {
    const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
    return stripeService.createCheckoutSession({
        ui_mode: 'embedded_page',
        mode: 'payment',
        currency: 'eur',
        allowed_payment_method_types: ['card'],
        expires_at: buildCheckoutSessionExpiresAt(now.getTime()),
        line_items: [{
            quantity: 1,
            price_data: {
                currency: 'eur',
                unit_amount: breakdown.totalCents,
                product_data: {
                    name: `Pedido ${order.orderNumber}`
                }
            }
        }],
        metadata: {
            orderId: order._id.toString(),
            userId
        },
        client_reference_id: order._id.toString(),
        customer_email: address.email,
        return_url: `${frontendUrl}/pedido-confirmado?session_id={CHECKOUT_SESSION_ID}`,
        submit_type: 'pay',
        locale: 'es'
    });
};

const releaseAndDeleteFailedOrder = async (order) => {
    try {
        await releaseOrderReservation(order);
        await Order.deleteOne({ _id: order._id });
    } catch (error) {
        // Si no se puede liberar, el pedido se queda activo para que la limpieza lo reintente.
        console.error(
            'Error al liberar la reserva del pedido fallido:',
            error && error.name ? error.name : 'error'
        );
    }
};

const releaseExistingOrderDueToChange = async (order) => {
    if (order.stripeCheckoutSessionId) {
        await expireSessionBestEffort(order.stripeCheckoutSessionId);
    }
    await releaseOrderReservation(order);
    await markOrderReservationReleased(order._id);
};

module.exports = router;
