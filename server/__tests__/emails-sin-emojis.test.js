const emailService = require('../services/emailService');

const EMOJI_RE = /[\p{Extended_Pictographic}\p{So}]/u;
const INVISIBLE_EMOJI_MARKS = [String.fromCodePoint(0xFE0F), String.fromCodePoint(0x200D)];

const buildOrder = (overrides = {}) => ({
    orderNumber: 'ORD-2026-0001',
    paymentMethod: 'tarjeta',
    products: [{ name: 'Lavadora', quantity: 1, price: 100 }],
    itemsPrice: 100,
    discountAmount: 0,
    taxPrice: 0,
    shippingPrice: 0,
    totalPrice: 100,
    pricingVersion: 2,
    shippingAddress: {
        fullName: 'Cliente Prueba',
        address: 'Calle Prueba 1',
        city: 'Ciudad Prueba',
        postalCode: '28001',
        phone: '600000000'
    },
    ...overrides
});

const returnRequest = {
    returnNumber: 'DEV-2026-0001',
    items: [{ name: 'Lavadora', quantity: 1, reason: 'no_lo_quiero' }]
};

const buildTemplates = () => {
    const templates = [
        emailService.welcomeEmail('Cliente Prueba', 'cliente@example.com'),
        emailService.invoiceEmail('Cliente Prueba', 'cliente@example.com', 'ORD-2026-0001'),
        emailService.returnConfirmationEmail('Cliente Prueba', 'cliente@example.com', returnRequest)
    ];

    for (const method of ['transferencia', 'contrareembolso', 'tarjeta', 'card', 'stripe', 'paypal', 'revolut_pay', 'apple_pay', 'google_pay', 'otro']) {
        templates.push(
            emailService.orderConfirmationEmail('Cliente Prueba', 'cliente@example.com', buildOrder({ paymentMethod: method }))
        );
    }

    for (const status of ['confirmado', 'procesando', 'enviado', 'entregado', 'cancelado', 'estado-desconocido', undefined]) {
        templates.push(
            emailService.orderStatusEmail('Cliente Prueba', 'cliente@example.com', 'ORD-2026-0001', 'pendiente', status)
        );
    }

    for (const status of ['aprobada', 'recibida', 'inspeccion', 'reembolsada', 'rechazada', 'cancelada', 'estado-desconocido', undefined]) {
        templates.push(
            emailService.returnStatusEmail('Cliente Prueba', 'cliente@example.com', 'DEV-2026-0001', status, {
                refundAmount: 100,
                refundMethod: 'tarjeta',
                rejectReason: 'motivo de prueba',
                returnLabel: 'etiqueta-prueba.pdf'
            })
        );
    }

    return templates;
};

describe('Correos sin emojis (#60)', () => {
    test('ningún asunto ni HTML lleva emojis, espacios sobrantes ni undefined', () => {
        for (const template of buildTemplates()) {
            expect(template.subject).not.toMatch(EMOJI_RE);
            expect(template.html).not.toMatch(EMOJI_RE);
            for (const mark of INVISIBLE_EMOJI_MARKS) {
                expect(template.subject).not.toContain(mark);
                expect(template.html).not.toContain(mark);
            }
            expect(template.subject).not.toContain('undefined');
            expect(template.subject).toBe(template.subject.trim());
            expect(template.subject).not.toMatch(/\s{2,}/);
        }
    });

    test('los estados desconocidos o vacíos usan el texto por defecto sin emoji', () => {
        for (const status of ['estado-desconocido', undefined]) {
            const orderEmail = emailService.orderStatusEmail('Cliente Prueba', 'cliente@example.com', 'ORD-2026-0001', 'pendiente', status);
            expect(orderEmail.subject).toBe('Actualización de Pedido #ORD-2026-0001');
            expect(orderEmail.html).toContain('El estado de tu pedido ha cambiado.');

            const returnEmail = emailService.returnStatusEmail('Cliente Prueba', 'cliente@example.com', 'DEV-2026-0001', status);
            expect(returnEmail.subject).toBe('Actualización Devolución DEV-2026-0001');
            expect(returnEmail.html).toContain('El estado de tu devolución ha cambiado.');
        }
    });

    test('los estados conocidos y los asuntos mantienen el texto esperado', () => {
        const confirmed = emailService.orderStatusEmail('Cliente Prueba', 'cliente@example.com', 'ORD-2026-0001', 'pendiente', 'enviado');
        expect(confirmed.subject).toBe('Actualización de Pedido #ORD-2026-0001');
        expect(confirmed.html).toContain('Tu pedido ha sido enviado y está en camino.');

        const welcome = emailService.welcomeEmail('Cliente Prueba', 'cliente@example.com');
        expect(welcome.subject).toBe('¡Bienvenido a ElectroMartinez!');

        const invoice = emailService.invoiceEmail('Cliente Prueba', 'cliente@example.com', 'ORD-2026-0001');
        expect(invoice.subject).toBe('Factura del Pedido #ORD-2026-0001');
    });
});
