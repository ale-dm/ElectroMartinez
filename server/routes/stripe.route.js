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
    buildCheckoutSessionExpiresAtDate,
    buildReservedUntil,
    reserveOrderReservation,
    releaseOrderReservation,
    markOrderReservationReleased
} = require('../services/reservationService');
const { reconcileReservationWithStripe } = require('../services/reservationCleanupService');

const SHIPPING_REQUIRED_FIELDS = ['fullName', 'address', 'city', 'postalCode', 'phone', 'email'];
const CHECKOUT_ORDER_INTERNAL_FIELDS = '+reservationStatus +reservedUntil +stripeCheckoutClientSecret +stripeCheckoutExpiresAt +reservationPreparedAt';
const ADDRESS_COMPARE_FIELDS = [...SHIPPING_REQUIRED_FIELDS, 'country', 'notes'];

const activeOrderFilter = (userId) => ({
    user: userId,
    paymentFlow: 'stripe_checkout',
    paymentStatus: 'pendiente',
    reservationStatus: 'active'
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

const isSessionUsable = (order, nowMs = Date.now()) => Boolean(
    order &&
    order.stripeCheckoutSessionId &&
    order.stripeCheckoutClientSecret &&
    order.stripeCheckoutExpiresAt &&
    new Date(order.stripeCheckoutExpiresAt).getTime() > nowMs + 30 * 1000
);

const sessionResponseBody = (order, breakdown) => ({
    clientSecret: order.stripeCheckoutClientSecret,
    sessionId: order.stripeCheckoutSessionId,
    orderId: order._id,
    orderNumber: order.orderNumber,
    amount: breakdown.totalCents,
    totalPrice: breakdown.totalPrice,
    breakdown
});

const responseForSession = ({ order, breakdown, session }) => ({
    clientSecret: session.client_secret,
    sessionId: session.id,
    orderId: order._id,
    orderNumber: order.orderNumber,
    amount: breakdown.totalCents,
    totalPrice: breakdown.totalPrice,
    breakdown
});

const isDuplicateActiveOrderError = (error) => Boolean(
    error &&
    error.code === 11000 &&
    (
        (error.keyPattern && Object.prototype.hasOwnProperty.call(error.keyPattern, 'user')) ||
        (error.keyValue && Object.prototype.hasOwnProperty.call(error.keyValue, 'user'))
    )
);

const waitForPreparedOrder = async (order) => {
    if (!order || order.reservationPreparedAt) return order;

    const deadline = Date.now() + 2000;
    let current = order;
    while (
        Date.now() < deadline &&
        current &&
        current.paymentStatus === 'pendiente' &&
        current.reservationStatus === 'active' &&
        !current.reservationPreparedAt
    ) {
        await sleep(25);
        current = await Order.findById(order._id).select(CHECKOUT_ORDER_INTERNAL_FIELDS);
    }
    return current;
};

const reconcileExistingOrder = async (order) => {
    let outcome;
    try {
        outcome = await reconcileReservationWithStripe(order);
    } catch (error) {
        console.error(
            'Error al reconciliar la sesión de Stripe:',
            error && error.name ? error.name : 'error'
        );
        throw new PricingError(
            'No se ha podido comprobar el estado del pago anterior. Inténtalo de nuevo.',
            503,
            'CHECKOUT_STATE_UNKNOWN'
        );
    }

    if (typeof outcome === 'string' && outcome.startsWith('released_')) {
        return 'released';
    }
    if (outcome === 'paid') {
        return 'paid';
    }

    console.warn('No se ha podido comprobar el estado de la sesión anterior:', outcome || 'unknown');
    throw new PricingError(
        'No se ha podido comprobar el estado del pago anterior. Inténtalo de nuevo.',
        503,
        'CHECKOUT_STATE_UNKNOWN'
    );
};

const getOrderSessionExpiresAt = (order) => {
    if (order.stripeCheckoutExpiresAt) return new Date(order.stripeCheckoutExpiresAt);
    if (order.createdAt) return new Date(order.createdAt.getTime() + CHECKOUT_SESSION_TTL_SECONDS * 1000);
    return null;
};

const createStripeSessionForOrder = (order) => {
    const expiresAtDate = getOrderSessionExpiresAt(order);
    if (!expiresAtDate || Number.isNaN(expiresAtDate.getTime())) {
        throw new Error('El pedido no tiene fecha de caducidad de sesión');
    }

    const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
    const params = {
        ui_mode: 'embedded_page',
        mode: 'payment',
        currency: 'eur',
        allowed_payment_method_types: ['card'],
        // Derivado de un dato guardado en el pedido: repetir produce los mismos parámetros.
        expires_at: Math.floor(expiresAtDate.getTime() / 1000),
        line_items: [{
            quantity: 1,
            price_data: {
                currency: 'eur',
                unit_amount: Math.round(Number(order.totalPrice) * 100),
                product_data: {
                    name: `Pedido ${order.orderNumber}`
                }
            }
        }],
        metadata: {
            orderId: order._id.toString(),
            userId: String(order.user)
        },
        client_reference_id: order._id.toString(),
        customer_email: order.shippingAddress.email,
        return_url: `${frontendUrl}/pedido-confirmado?session_id={CHECKOUT_SESSION_ID}`,
        submit_type: 'pay',
        locale: 'es'
    };

    return stripeService.createCheckoutSession(params, {
        idempotencyKey: `checkout-session-${order._id.toString()}`
    });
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

        const requested = parseRequestedItems(items);

        for (let attempt = 0; attempt < 5; attempt += 1) {
            const now = new Date();
            let existing = await Order.findOne(activeOrderFilter(req.user.id))
                .sort({ createdAt: -1 })
                .select(CHECKOUT_ORDER_INTERNAL_FIELDS);

            if (existing && !existing.reservationPreparedAt) {
                existing = await waitForPreparedOrder(existing);
                if (!existing) continue;
                if (existing.paymentStatus !== 'pendiente' || existing.reservationStatus !== 'active') {
                    continue;
                }
                if (!existing.reservationPreparedAt) {
                    throw new PricingError(
                        'El pago se está preparando. Inténtalo de nuevo.',
                        503,
                        'CHECKOUT_IN_PROGRESS'
                    );
                }
            }

            let ownReservation = null;
            if (existing) {
                if (cartMatchesOrder(requested, couponCode, address, existing)) {
                    ownReservation = {
                        items: existing.items,
                        couponCode: existing.coupon && existing.coupon.code
                    };
                } else {
                    const outcome = await reconcileExistingOrder(existing);
                    if (outcome === 'paid') {
                        return res.status(409).json({
                            code: 'PREVIOUS_ORDER_PAID',
                            msg: 'El pago anterior ya se ha completado. Revisa tu pedido.'
                        });
                    }
                    existing = null;
                }
            }

            const { breakdown, items: resolvedItems, coupon } = await resolveCartQuote({
                items,
                couponCode,
                now,
                ownReservation
            });

            const reconcileBeforeReplace = async () => {
                if (!(existing && ownReservation)) return null;
                const outcome = await reconcileExistingOrder(existing);
                existing = null;
                ownReservation = null;
                return outcome;
            };

            if (
                normalizeCouponCode(couponCode) &&
                breakdown.coupon &&
                !breakdown.coupon.applied &&
                breakdown.coupon.reason === 'exhausted'
            ) {
                const outcome = await reconcileBeforeReplace();
                if (outcome === 'paid') {
                    return res.status(409).json({
                        code: 'PREVIOUS_ORDER_PAID',
                        msg: 'El pago anterior ya se ha completado. Revisa tu pedido.'
                    });
                }
                throw new PricingError('Este cupón ha alcanzado su límite de uso', 400, 'COUPON_EXHAUSTED');
            }

            if (!matchesExpectedTotal(expectedTotal, breakdown)) {
                const outcome = await reconcileBeforeReplace();
                if (outcome === 'paid') {
                    return res.status(409).json({
                        code: 'PREVIOUS_ORDER_PAID',
                        msg: 'El pago anterior ya se ha completado. Revisa tu pedido.'
                    });
                }
                return res.status(409).json({
                    code: 'TOTAL_CHANGED',
                    msg: 'Los precios o el total han cambiado. Revisa el resumen antes de pagar.',
                    breakdown
                });
            }

            if (breakdown.totalCents < STRIPE_MINIMUM_CENTS) {
                const outcome = await reconcileBeforeReplace();
                if (outcome === 'paid') {
                    return res.status(409).json({
                        code: 'PREVIOUS_ORDER_PAID',
                        msg: 'El pago anterior ya se ha completado. Revisa tu pedido.'
                    });
                }
                return res.status(400).json({
                    code: 'BELOW_STRIPE_MINIMUM',
                    msg: `El importe total (${breakdown.totalPrice.toFixed(2)}€) es inferior al mínimo que admite Stripe (0,50€). Revisa el cupón o elige otro método de pago.`,
                    breakdown
                });
            }

            if (existing && ownReservation && !orderMatchesBreakdown(existing, breakdown)) {
                const outcome = await reconcileBeforeReplace();
                if (outcome === 'paid') {
                    return res.status(409).json({
                        code: 'PREVIOUS_ORDER_PAID',
                        msg: 'El pago anterior ya se ha completado. Revisa tu pedido.'
                    });
                }
                continue;
            }

            // Reintento con el mismo carrito: se reutiliza pedido y reserva, sin apartar dos veces.
            if (existing && ownReservation) {
                if (isSessionUsable(existing)) {
                    return res.json(sessionResponseBody(existing, breakdown));
                }

                if (existing.stripeCheckoutSessionId) {
                    // La sesión anterior ya no sirve: solo se sustituye si Stripe confirma
                    // que está caducada; si está pagada se finaliza y si no se sabe se para.
                    const outcome = await reconcileExistingOrder(existing);
                    if (outcome === 'paid') {
                        return res.status(409).json({
                            code: 'PREVIOUS_ORDER_PAID',
                            msg: 'El pago anterior ya se ha completado. Revisa tu pedido.'
                        });
                    }
                    existing = null;
                    ownReservation = null;
                    continue;
                }

                // Reserva activa sin sesión: se crea la sesión para el mismo pedido con clave
                // de idempotencia. Si falla, no se libera ni se borra (puede ser una petición duplicada).
                const result = await createSessionForExistingOrder(existing, breakdown);
                return res.status(result.status).json(result.body);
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
                stripeCheckoutExpiresAt: buildCheckoutSessionExpiresAtDate(now.getTime()),
                reservedUntil: buildReservedUntil(now.getTime())
            };

            if (couponData) orderData.coupon = couponData;

            const order = new Order(orderData);
            try {
                await order.save();
            } catch (error) {
                if (isDuplicateActiveOrderError(error)) {
                    // Otra petición del mismo usuario acaba de reservar: se reutiliza la suya.
                    continue;
                }
                throw error;
            }

            try {
                await reserveOrderReservation(order);
            } catch (error) {
                if (!error || !error.rollbackFailed) {
                    await Order.deleteOne({ _id: order._id }).catch(() => {});
                }
                throw error;
            }

            await Order.updateOne(
                { _id: order._id },
                { $set: { reservationPreparedAt: new Date() } }
            );

            try {
                const session = await createStripeSessionForOrder(order);
                if (!session || !session.id || !session.client_secret) {
                    throw new Error('Stripe no devolvió la sesión de pago');
                }

                await Order.updateOne(
                    { _id: order._id },
                    {
                        $set: {
                            stripeCheckoutSessionId: session.id,
                            stripeCheckoutClientSecret: session.client_secret
                        }
                    }
                );
                order.stripeCheckoutSessionId = session.id;

                return res.json(responseForSession({ order, breakdown, session }));
            } catch (error) {
                // Puede que una petición duplicada haya guardado la misma sesión (idempotencia).
                const current = await Order.findById(order._id).select(CHECKOUT_ORDER_INTERNAL_FIELDS);
                if (current && isSessionUsable(current)) {
                    return res.json(sessionResponseBody(current, breakdown));
                }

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
        }

        throw new PricingError(
            'El pago se está preparando. Inténtalo de nuevo.',
            503,
            'CHECKOUT_IN_PROGRESS'
        );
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

const createSessionForExistingOrder = async (existing, breakdown) => {
    try {
        const session = await createStripeSessionForOrder(existing);
        if (!session || !session.id || !session.client_secret) {
            throw new Error('Stripe no devolvió la sesión de pago');
        }

        await Order.updateOne(
            { _id: existing._id },
            {
                $set: {
                    stripeCheckoutSessionId: session.id,
                    stripeCheckoutClientSecret: session.client_secret
                }
            }
        );

        return {
            status: 200,
            body: responseForSession({ order: existing, breakdown, session })
        };
    } catch (error) {
        // No se libera ni se borra el pedido existente: puede ser una petición duplicada
        // sobre el pedido de otra que sí va bien.
        if (error instanceof stripeService.StripeConfigError) {
            console.error('Stripe no disponible:', error.code);
            return {
                status: 503,
                body: { code: error.code, msg: error.message }
            };
        }
        console.error(
            'Error al crear la sesión de pago de Stripe:',
            error && error.type ? error.type : 'stripe_error'
        );
        return {
            status: 502,
            body: { msg: 'No se ha podido iniciar el pago. Inténtalo de nuevo.' }
        };
    }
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

module.exports = router;
