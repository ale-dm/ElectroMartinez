const express = require('express');
const request = require('supertest');

jest.mock('resend', () => {
    const send = jest.fn();
    const Resend = jest.fn(function ResendMock() {
        return { emails: { send } };
    });
    return {
        Resend,
        __mockSend: send
    };
});

const { __mockSend: mockSend } = require('resend');
const emailService = require('../services/emailService');
const contactRoutes = require('../routes/contact.route');
const { contactLimiter } = require('../middleware/security');

const EMOJI_RE = /[\p{Extended_Pictographic}\p{So}]/u;
const CONTACT_TO = 'tienda-contacto@example.com';

const createApp = () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.use('/api/contact', contactRoutes);
    return app;
};

const validPayload = (overrides = {}) => ({
    name: 'Ana Pérez',
    email: 'ana@example.com',
    subject: 'Consulta sobre una lavadora',
    message: 'Hola, quiero saber si hay existencias.\nGracias.',
    ...overrides
});

let app;
let ipCounter = 0;

const nextIp = () => {
    ipCounter += 1;
    return `10.20.0.${ipCounter}`;
};

const postContact = (payload, ip = nextIp()) => (
    request(app)
        .post('/api/contact')
        .set('X-Forwarded-For', ip)
        .send(payload)
);

describe('Formulario de contacto (#28)', () => {
    const originalContactEmail = process.env.CONTACT_EMAIL;
    const originalResendKey = process.env.RESEND_API_KEY;

    beforeAll(() => {
        app = createApp();
    });

    beforeEach(() => {
        mockSend.mockReset();
        mockSend.mockResolvedValue({ data: { id: 'correo-prueba-1' }, error: null });
        process.env.CONTACT_EMAIL = CONTACT_TO;
        process.env.RESEND_API_KEY = 're_clave_inventada_pruebas';
    });

    afterAll(() => {
        if (originalContactEmail === undefined) delete process.env.CONTACT_EMAIL;
        else process.env.CONTACT_EMAIL = originalContactEmail;
        if (originalResendKey === undefined) delete process.env.RESEND_API_KEY;
        else process.env.RESEND_API_KEY = originalResendKey;
    });

    test('envía al correo de la tienda con replyTo, sin copia al remitente y con el contenido escapado', async () => {
        const res = await postContact({
            name: 'Ana <b>Pérez</b>',
            email: 'ana@example.com',
            subject: 'Consulta <script>alert(1)</script>',
            message: 'Hola & adiós <img src=x onerror=alert(1)>\nSegunda línea',
            to: 'atacante@example.com',
            contactEmail: 'atacante@example.com'
        }).expect(200);

        expect(res.body).toEqual({ message: 'Mensaje enviado correctamente.' });
        expect(mockSend).toHaveBeenCalledTimes(1);

        const [sent] = mockSend.mock.calls[0];
        expect(sent.to).toBe(CONTACT_TO);
        expect(sent.replyTo).toBe('ana@example.com');
        expect(sent.subject).toBe('Nuevo mensaje desde el formulario de contacto');
        expect(sent.subject).not.toMatch(/[\r\n]/);
        expect(sent.replyTo).not.toMatch(/[\r\n]/);
        expect(sent.to).not.toBe('ana@example.com');
        expect(sent.to).not.toBe('atacante@example.com');

        expect(sent.html).toContain('Ana &lt;b&gt;Pérez&lt;/b&gt;');
        expect(sent.html).toContain('Consulta &lt;script&gt;alert(1)&lt;/script&gt;');
        expect(sent.html).toContain('Hola &amp; adiós &lt;img src=x onerror=alert(1)&gt;');
        expect(sent.html).toContain('Segunda línea');
        expect(sent.html).toContain('<br>');
        expect(sent.html).not.toContain('<script>');
        expect(sent.html).not.toContain('<b>');
        expect(sent.html).not.toContain('<img');

        expect(sent.subject).not.toMatch(EMOJI_RE);
        expect(sent.html).not.toMatch(EMOJI_RE);
    });

    test('valida tipos, campos vacíos, longitudes y formato de correo sin llamar al proveedor', async () => {
        const invalidPayloads = [
            validPayload({ name: { $ne: null } }),
            validPayload({ email: ['ana@example.com'] }),
            validPayload({ message: null }),
            validPayload({ subject: '   ' }),
            validPayload({ email: 'ana@example.com\r\nBcc: spam@example.com' }),
            validPayload({ email: 'ana@' }),
            validPayload({ name: 'a'.repeat(101) }),
            validPayload({ subject: 'a'.repeat(151) }),
            validPayload({ message: 'a'.repeat(5001) })
        ];

        for (const payload of invalidPayloads) {
            const res = await postContact(payload).expect(400);
            expect(typeof res.body.error).toBe('string');
            expect(res.body.error.length).toBeGreaterThan(0);
        }

        expect(mockSend).not.toHaveBeenCalled();
    });

    test('rechaza saltos de línea en nombre o asunto para evitar inyección de cabeceras', async () => {
        const withSubjectInjection = await postContact(validPayload({
            subject: 'Hola\r\nBcc: spam@example.com'
        })).expect(400);
        expect(withSubjectInjection.body.error).toBe('Los datos del formulario no son válidos.');

        const withNameInjection = await postContact(validPayload({
            name: 'Ana\r\nX-Custom: 1'
        })).expect(400);
        expect(withNameInjection.body.error).toBe('Los datos del formulario no son válidos.');

        expect(mockSend).not.toHaveBeenCalled();
    });

    test('responde 503 sin datos internos si falta CONTACT_EMAIL o RESEND_API_KEY', async () => {
        process.env.CONTACT_EMAIL = '';
        const withoutContact = await postContact(validPayload()).expect(503);
        expect(withoutContact.body.error).toMatch(/no está disponible/i);
        expect(JSON.stringify(withoutContact.body)).not.toContain('CONTACT_EMAIL');
        expect(JSON.stringify(withoutContact.body)).not.toContain('RESEND_API_KEY');

        process.env.CONTACT_EMAIL = 'no-es-un-correo';
        await postContact(validPayload()).expect(503);

        process.env.CONTACT_EMAIL = CONTACT_TO;
        process.env.RESEND_API_KEY = '';
        const withoutApiKey = await postContact(validPayload()).expect(503);
        expect(withoutApiKey.body.error).toMatch(/no está disponible/i);
        expect(JSON.stringify(withoutApiKey.body)).not.toContain('RESEND_API_KEY');

        expect(mockSend).not.toHaveBeenCalled();
    });

    test('error del proveedor responde 502 con mensaje entendible y sin filtrar datos internos ni personales', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const consoleWarn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        try {
            mockSend.mockResolvedValueOnce({
                data: null,
                error: { message: 'detalle interno del proveedor 123' }
            });

            const failed = await postContact(validPayload({
                name: 'Persona Secreta',
                email: 'persona.secreta@example.com',
                message: 'contenido privado del mensaje'
            })).expect(502);

            expect(failed.body.error).toMatch(/no se ha podido enviar/i);
            const serialized = JSON.stringify(failed.body);
            expect(serialized).not.toContain('detalle interno');
            expect(serialized).not.toContain('Persona Secreta');
            expect(serialized).not.toContain('persona.secreta@example.com');
            expect(serialized).not.toContain('contenido privado');

            mockSend.mockRejectedValueOnce(new Error('fallo de red interno'));
            const thrown = await postContact(validPayload()).expect(502);
            expect(thrown.body.error).toMatch(/no se ha podido enviar/i);
            expect(JSON.stringify(thrown.body)).not.toContain('fallo de red interno');

            const logged = [...consoleError.mock.calls, ...consoleWarn.mock.calls]
                .flat()
                .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
                .join(' ');
            expect(logged).not.toContain('persona.secreta@example.com');
            expect(logged).not.toContain('contenido privado');
        } finally {
            consoleError.mockRestore();
            consoleWarn.mockRestore();
        }
    });

    test('el límite específico bloquea tras superar el máximo por IP', async () => {
        const limitIp = '10.99.99.99';
        contactLimiter.resetKey(limitIp);

        for (let i = 0; i < 5; i += 1) {
            await postContact(validPayload(), limitIp).expect(200);
        }

        const blocked = await postContact(validPayload(), limitIp).expect(429);
        expect(blocked.body.error).toMatch(/demasiados mensajes/i);
        expect(mockSend).toHaveBeenCalledTimes(5);

        await postContact(validPayload(), '10.99.99.100').expect(200);
        expect(mockSend).toHaveBeenCalledTimes(6);
    });

    test('la plantilla de contacto no lleva emojis', () => {
        const template = emailService.contactEmail({
            name: 'Ana Pérez',
            email: 'ana@example.com',
            subject: 'Consulta',
            message: 'Hola',
            to: CONTACT_TO
        });
        expect(template.subject).not.toMatch(EMOJI_RE);
        expect(template.html).not.toMatch(EMOJI_RE);
    });
});
