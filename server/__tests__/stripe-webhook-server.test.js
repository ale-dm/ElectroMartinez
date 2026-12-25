const crypto = require('crypto');
const request = require('supertest');
const mongoose = require('mongoose');

const app = require('../server');

const signPayload = (payload, secret) => {
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}.${payload}`)
        .digest('hex');
    return `t=${timestamp},v1=${signature}`;
};

describe('Webhook de Stripe montado en server.js', () => {
    const secret = 'whsec_inventado_servidor';

    beforeAll(async () => {
        process.env.STRIPE_SECRET_KEY = 'sk_test_inventada_servidor';
        process.env.STRIPE_WEBHOOK_SECRET = secret;
        await mongoose.connection.asPromise();
    });

    afterAll(async () => {
        await mongoose.connection.close();
    });

    test('recibe el cuerpo sin procesar pasando por CORS y el limitador general', async () => {
        const payload = JSON.stringify({
            id: 'evt_sin_interes',
            type: 'ping',
            data: { object: { id: 'cs_test_servidor' } }
        });

        const response = await request(app)
            .post('/api/stripe/webhook')
            .set('Content-Type', 'application/json')
            .set('Origin', 'http://localhost:5173')
            .set('stripe-signature', signPayload(payload, secret))
            .send(payload);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ received: true });
        expect(response.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    });

    test('rechaza una firma inválida', async () => {
        const payload = JSON.stringify({
            id: 'evt_sin_interes',
            type: 'ping',
            data: { object: {} }
        });

        const response = await request(app)
            .post('/api/stripe/webhook')
            .set('Content-Type', 'application/json')
            .set('stripe-signature', 't=123,v1=invalida')
            .send(payload);

        expect(response.status).toBe(400);
        expect(response.body.code).toBe('INVALID_SIGNATURE');
    });
});
