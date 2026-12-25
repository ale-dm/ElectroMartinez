const express = require('express');
const router = express.Router();
const stripeService = require('../services/stripeService');
const { processStripeEvent } = require('../services/stripeWebhookService');

const sendWebhookError = (res, status, message, code) => {
    return res.status(status).json({
        error: message,
        msg: message,
        ...(code ? { code } : {})
    });
};

const getRawBody = (req) => {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === 'string') return Buffer.from(req.body);
    if (req.body && typeof req.body === 'object') return Buffer.from(JSON.stringify(req.body));
    return Buffer.alloc(0);
};

// Se monta antes del bodyParser.json en server.js para conservar el cuerpo sin procesar.
router.post('/', express.raw({ type: '*/*', limit: '2mb' }), async (req, res) => {
    let webhookSecret;
    try {
        webhookSecret = stripeService.getWebhookSecret();
    } catch (error) {
        if (error instanceof stripeService.StripeConfigError) {
            console.error('Webhook de Stripe no configurado:', error.code);
            return sendWebhookError(res, 503, error.message, error.code);
        }
        console.error('Error al configurar el webhook de Stripe');
        return sendWebhookError(res, 500, 'Error al procesar el aviso de Stripe');
    }

    try {
        stripeService.assertTestStripeKey();

        const payload = getRawBody(req);
        const signature = req.headers['stripe-signature'];

        if (!signature || !payload.length) {
            return sendWebhookError(res, 400, 'Firma de Stripe no válida', 'INVALID_SIGNATURE');
        }

        let event;
        try {
            event = stripeService.constructWebhookEvent(payload, signature, webhookSecret);
        } catch (error) {
            console.warn('Webhook de Stripe rechazado: firma no válida');
            return sendWebhookError(res, 400, 'Firma de Stripe no válida', 'INVALID_SIGNATURE');
        }

        await processStripeEvent(event);
        return res.status(200).json({ received: true });
    } catch (error) {
        if (error instanceof stripeService.StripeConfigError) {
            console.error('Webhook de Stripe no disponible:', error.code);
            return sendWebhookError(res, 503, error.message, error.code);
        }
        console.error(
            'Error al procesar el webhook de Stripe:',
            error && error.name ? error.name : 'error'
        );
        return sendWebhookError(res, 500, 'Error al procesar el aviso de Stripe');
    }
});

module.exports = router;
