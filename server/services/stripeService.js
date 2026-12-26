const Stripe = require('stripe');

class StripeConfigError extends Error {
    constructor(message, code = 'STRIPE_NOT_CONFIGURED') {
        super(message);
        this.name = 'StripeConfigError';
        this.status = 503;
        this.code = code;
    }
}

const getTestStripeKey = () => {
    const raw = process.env.STRIPE_SECRET_KEY;
    const key = typeof raw === 'string' ? raw.trim() : '';

    if (!key) {
        throw new StripeConfigError('Stripe no está configurado', 'STRIPE_NOT_CONFIGURED');
    }

    // La tienda es una demostración: nunca se aceptan claves reales (live).
    if (!/^(sk|rk)_test_/.test(key)) {
        throw new StripeConfigError(
            'Solo se admite una clave de Stripe en modo de prueba',
            'STRIPE_NOT_TEST_KEY'
        );
    }

    return key;
};

const assertTestStripeKey = () => {
    getTestStripeKey();
};

const getStripeClient = () => {
    return new Stripe(getTestStripeKey());
};

const getWebhookSecret = () => {
    const raw = process.env.STRIPE_WEBHOOK_SECRET;
    const secret = typeof raw === 'string' ? raw.trim() : '';

    if (!secret) {
        throw new StripeConfigError(
            'El webhook de Stripe no está configurado',
            'STRIPE_WEBHOOK_NOT_CONFIGURED'
        );
    }

    return secret;
};

const constructWebhookEvent = (payload, signature, secret) => {
    const stripe = getStripeClient();
    return stripe.webhooks.constructEvent(payload, signature, secret);
};

const createCheckoutSession = (params, options) => {
    const stripe = getStripeClient();
    return options
        ? stripe.checkout.sessions.create(params, options)
        : stripe.checkout.sessions.create(params);
};

const retrieveCheckoutSession = (sessionId) => {
    const stripe = getStripeClient();
    return stripe.checkout.sessions.retrieve(sessionId);
};

const expireCheckoutSession = (sessionId) => {
    const stripe = getStripeClient();
    return stripe.checkout.sessions.expire(sessionId);
};

const createRefund = (params, options) => {
    const stripe = getStripeClient();
    return options
        ? stripe.refunds.create(params, options)
        : stripe.refunds.create(params);
};

const retrieveRefund = (refundId) => {
    const stripe = getStripeClient();
    return stripe.refunds.retrieve(refundId);
};

module.exports = {
    StripeConfigError,
    getTestStripeKey,
    assertTestStripeKey,
    getStripeClient,
    getWebhookSecret,
    constructWebhookEvent,
    createCheckoutSession,
    retrieveCheckoutSession,
    expireCheckoutSession,
    createRefund,
    retrieveRefund
};
