const express = require('express');
const router = express.Router();
const { contactLimiter } = require('../middleware/security');
const { sendContactEmail } = require('../services/emailService');

const EMAIL_PATTERN = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/;
const MAX_LENGTHS = {
    name: 100,
    email: 254,
    subject: 150,
    message: 5000
};

const readBody = (body) => (
    body && typeof body === 'object' && !Array.isArray(body) ? body : {}
);

// @route   POST /api/contact
// @desc    Enviar un mensaje del formulario de contacto al correo de la tienda
// @access  Public
router.post('/', contactLimiter, async (req, res) => {
    try {
        const body = readBody(req.body);
        const fields = ['name', 'email', 'subject', 'message'];

        if (fields.some((field) => body[field] !== undefined && typeof body[field] !== 'string')) {
            return res.status(400).json({ error: 'Los datos del formulario no son válidos.' });
        }

        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const email = typeof body.email === 'string' ? body.email.trim() : '';
        const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
        const message = typeof body.message === 'string' ? body.message.trim() : '';

        if (!name || !email || !subject || !message) {
            return res.status(400).json({ error: 'Completa todos los campos del formulario.' });
        }

        if (
            name.length > MAX_LENGTHS.name ||
            email.length > MAX_LENGTHS.email ||
            subject.length > MAX_LENGTHS.subject ||
            message.length > MAX_LENGTHS.message
        ) {
            return res.status(400).json({ error: 'Alguno de los campos es demasiado largo.' });
        }

        if (CONTROL_CHARS.test(name) || CONTROL_CHARS.test(subject)) {
            return res.status(400).json({ error: 'Los datos del formulario no son válidos.' });
        }

        if (!EMAIL_PATTERN.test(email)) {
            return res.status(400).json({ error: 'El correo electrónico no es válido.' });
        }

        const contactEmail = typeof process.env.CONTACT_EMAIL === 'string'
            ? process.env.CONTACT_EMAIL.trim()
            : '';
        const hasResendKey = typeof process.env.RESEND_API_KEY === 'string'
            && process.env.RESEND_API_KEY.trim() !== '';

        if (!contactEmail || !EMAIL_PATTERN.test(contactEmail) || !hasResendKey) {
            return res.status(503).json({
                error: 'El formulario de contacto no está disponible en este momento. Inténtalo de nuevo más tarde.'
            });
        }

        const result = await sendContactEmail({
            name,
            email,
            subject,
            message,
            to: contactEmail
        });

        if (!result.success) {
            return res.status(502).json({
                error: 'No se ha podido enviar el mensaje. Inténtalo de nuevo más tarde.'
            });
        }

        return res.status(200).json({ message: 'Mensaje enviado correctamente.' });
    } catch (error) {
        return res.status(500).json({
            error: 'No se ha podido enviar el mensaje. Inténtalo de nuevo más tarde.'
        });
    }
});

module.exports = router;
