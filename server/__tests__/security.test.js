const { spawnSync } = require('child_process');
const path = require('path');
const express = require('express');
const request = require('supertest');

const { registerLimiter } = require('../middleware/security');

describe('Middleware de seguridad', () => {
    test('el módulo carga sin el aviso de exportación por defecto de express-rate-limit', () => {
        const result = spawnSync(
            process.execPath,
            ['-e', "require('./middleware/security')"],
            {
                cwd: path.join(__dirname, '..'),
                encoding: 'utf8'
            }
        );

        expect(result.status).toBe(0);
        expect(`${result.stdout}${result.stderr}`).not.toContain('WRN_ERL_DEPRECATED_DEFAULT_EXPORT');
    });

    test('el limitador de registro sigue bloqueando tras agotar los intentos', async () => {
        const app = express();
        app.post('/register', registerLimiter, (req, res) => res.json({ ok: true }));

        for (let i = 0; i < 3; i += 1) {
            const allowed = await request(app).post('/register').send({});
            expect(allowed.status).toBe(200);
        }

        const blocked = await request(app).post('/register').send({});
        expect(blocked.status).toBe(429);
        expect(blocked.body.error).toMatch(/Demasiados intentos de registro/);
    });
});
