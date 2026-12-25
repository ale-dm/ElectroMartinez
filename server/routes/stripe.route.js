const express = require('express');
const router = express.Router();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const auth = require('../middleware/auth');
const {
    STRIPE_MINIMUM_CENTS,
    PricingError,
    matchesExpectedTotal,
    resolveCartQuote
} = require('../services/pricingService');

// @route   POST api/stripe/create-payment-intent
// @desc    Create payment intent for specific payment method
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
        console.error('❌ Error creating payment intent:', error);
        res.status(500).json({ msg: 'Error al crear payment intent' });
    }
});

module.exports = router;
