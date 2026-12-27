const request = require('supertest');
const mongoose = require('mongoose');

const originalTrustProxy = process.env.TRUST_PROXY;
delete process.env.TRUST_PROXY;

const warnings = [];
const consoleWarn = jest.spyOn(console, 'warn').mockImplementation((...args) => {
    warnings.push(args.join(' '));
});
const app = require('../server');
consoleWarn.mockRestore();

if (originalTrustProxy === undefined) delete process.env.TRUST_PROXY;
else process.env.TRUST_PROXY = originalTrustProxy;

describe('TRUST_PROXY sin configurar (#71)', () => {
    beforeAll(async () => {
        await mongoose.connection.asPromise();
    });

    afterAll(async () => {
        await mongoose.connection.close();
    });

    test('la app real de server.js no confía en cabeceras de proxy y avisa en el registro', () => {
        expect(app.get('trust proxy')).toBe(false);
        expect(warnings.some((message) => /TRUST_PROXY/.test(message))).toBe(true);
    });

    test('si no se confía en el proxy, cambiar X-Forwarded-For no da otro cupo', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            for (let i = 0; i < 3; i += 1) {
                await request(app)
                    .post('/api/user/register')
                    .set('X-Forwarded-For', `203.0.113.${i + 1}`)
                    .send({})
                    .expect(400);
            }

            const blocked = await request(app)
                .post('/api/user/register')
                .set('X-Forwarded-For', '203.0.113.99')
                .send({})
                .expect(429);
            expect(blocked.body.error).toMatch(/Demasiados intentos de registro/);
        } finally {
            consoleError.mockRestore();
        }
    });
});
