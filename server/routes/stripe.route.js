const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth');
const Order = require('../models/Order');
const stripeService = require('../services/stripeService');
const {
    STRIPE_MINIMUM_CENTS,
    PricingError,
    matchesExpectedTotal,
    resolveCartQuote
} = require('../services/pricingService');

const SHIPPING_REQUIRED_FIELDS = ['fullName', 'address', 'city', 'postalCode', 'phone', 'email'];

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
// @desc    Crea el pedido pendiente y una sesión de Stripe Checkout incrustada (solo tarjeta y modo prueba)
// @access  Private
router.post('/create-checkout-session', auth, async (req, res) => {
    try {
        const { items, couponCode, expectedTotal, shippingAddress } = req.body || {};

        const address = normalizeShippingAddress(shippingAddress);
        const { breakdown, items: resolvedItems, coupon } = await resolveCartQuote({ items, couponCode });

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

        // Rechaza claves reales antes de crear nada.
        stripeService.assertTestStripeKey();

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
            pricingVersion: 2
        };

        if (couponData) orderData.coupon = couponData;

        const order = new Order(orderData);
        await order.save();

        try {
            const frontendUrl = (process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '');
            const session = await stripeService.createCheckoutSession({
                ui_mode: 'embedded_page',
                mode: 'payment',
                currency: 'eur',
                allowed_payment_method_types: ['card'],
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
                    userId: req.user.id
                },
                client_reference_id: order._id.toString(),
                customer_email: address.email,
                return_url: `${frontendUrl}/pedido-confirmado?session_id={CHECKOUT_SESSION_ID}`,
                submit_type: 'pay',
                locale: 'es'
            });

            if (!session || !session.id || !session.client_secret) {
                throw new Error('Stripe no devolvió la sesión de pago');
            }

            await Order.updateOne(
                { _id: order._id },
                { $set: { stripeCheckoutSessionId: session.id } }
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
            // Si Stripe falla no queda un pedido pendiente huérfano.
            await Order.deleteOne({ _id: order._id }).catch(() => {});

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

module.exports = router;
