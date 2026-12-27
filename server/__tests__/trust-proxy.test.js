const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

const originalTrustProxy = process.env.TRUST_PROXY;
process.env.TRUST_PROXY = '1';
const app = require('../server');
if (originalTrustProxy === undefined) delete process.env.TRUST_PROXY;
else process.env.TRUST_PROXY = originalTrustProxy;

const { parseTrustProxy, applyTrustProxy } = require('../config/trustProxy');

describe('TRUST_PROXY y cupos por visitante detrás de un proxy (#71)', () => {
    beforeAll(async () => {
        await mongoose.connection.asPromise();
    });

    afterAll(async () => {
        await mongoose.connection.close();
    });

    test('interpreta un entero >= 1 como número exacto de proxies', () => {
        expect(parseTrustProxy('1')).toEqual({ value: 1, warning: null });
        expect(parseTrustProxy(' 2 ')).toEqual({ value: 2, warning: null });
    });

    test.each([
        ['ausente', undefined],
        ['vacía', ''],
        ['solo espacios', '   '],
        ['0', '0'],
        ['negativa', '-1'],
        ['con decimales', '1.5'],
        ['true', 'true'],
        ['texto', 'texto-secreto-123']
    ])('con TRUST_PROXY %s no confía en ninguna cabecera y avisa sin datos sensibles', (_caso, rawValue) => {
        const logger = { warn: jest.fn() };
        const localApp = express();

        const value = applyTrustProxy(localApp, rawValue, logger);

        expect(value).toBe(false);
        expect(localApp.get('trust proxy')).toBe(false);
        expect(logger.warn).toHaveBeenCalledTimes(1);
        const message = logger.warn.mock.calls[0][0];
        expect(message).toMatch(/TRUST_PROXY/);
        if (typeof rawValue === 'string' && rawValue.trim() !== '') {
            expect(message).not.toContain(rawValue.trim());
        }
    });

    test('dos clientes distintos detrás del proxy tienen cupos separados', async () => {
        const sendRegister = (clientIp) => request(app)
            .post('/api/user/register')
            .set('X-Forwarded-For', clientIp)
            .send({});

        for (let i = 0; i < 3; i += 1) {
            await sendRegister('198.51.100.10').expect(400);
        }
        const blocked = await sendRegister('198.51.100.10').expect(429);
        expect(blocked.body.error).toMatch(/Demasiados intentos de registro/);

        await sendRegister('198.51.100.11').expect(400);
    });

    test('un X-Forwarded-For añadido por el navegador no sirve para saltarse el límite', async () => {
        const realClientIp = '198.51.100.20';
        const sendRegister = (spoofedIp) => request(app)
            .post('/api/user/register')
            .set('X-Forwarded-For', `${spoofedIp}, ${realClientIp}`)
            .send({});

        for (let i = 0; i < 3; i += 1) {
            await sendRegister(`192.0.2.${i + 1}`).expect(400);
        }

        const blocked = await sendRegister('192.0.2.99').expect(429);
        expect(blocked.body.error).toMatch(/Demasiados intentos de registro/);
    });
});
