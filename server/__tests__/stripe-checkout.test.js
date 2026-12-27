const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const webhookRoutes = require('../routes/stripeWebhook.route');
const stripeRoutes = require('../routes/stripe.route');
const orderRoutes = require('../routes/order.route');
const adminRoutes = require('../routes/admin.route');
const productRoutes = require('../routes/product.route');
const stripeService = require('../services/stripeService');
const emailService = require('../services/emailService');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Category = require('../models/Category');
const Coupon = require('../models/Coupon');
const Notification = require('../models/Notification');
const Counter = require('../models/Counter');
const User = require('../models/User');
const { generateInvoice } = require('../services/pdfService');

const WEBHOOK_SECRET = 'whsec_inventado_pruebas';
const TEST_KEY = 'sk_test_inventada_pruebas';

const createApp = () => {
    const app = express();
    app.use('/api/stripe/webhook', webhookRoutes);
    app.use(express.json());
    app.use('/api/stripe', stripeRoutes);
    app.use('/api/order', orderRoutes);
    app.use('/api/admin', adminRoutes);
    app.use('/api/product', productRoutes);
    return app;
};

const shippingAddress = {
    fullName: 'Cliente Pruebas',
    address: 'Calle Prueba 1',
    city: 'Ciudad Prueba',
    postalCode: '28001',
    country: 'España',
    phone: '600000000',
    email: 'cliente@pruebas.test'
};

const signPayload = (payload, secret = WEBHOOK_SECRET) => {
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}.${payload}`)
        .digest('hex');
    return `t=${timestamp},v1=${signature}`;
};

const buildEvent = (session = {}, type = 'checkout.session.completed') => ({
    id: 'evt_test',
    type,
    data: {
        object: {
            id: 'cs_test_1',
            object: 'checkout.session',
            payment_status: 'paid',
            amount_total: 10000,
            currency: 'eur',
            payment_intent: 'pi_test_1',
            metadata: {},
            ...session
        }
    }
});

const sendWebhook = (app, event, options = {}) => {
    const payload = JSON.stringify(event);
    const req = request(app)
        .post('/api/stripe/webhook')
        .set('Content-Type', 'application/json');

    if (options.signature !== null) {
        req.set('stripe-signature', options.signature || signPayload(payload, options.secret));
    }

    return req.send(payload);
};

const invoicePdfText = (buffer) => {
    const zlib = require('zlib');
    const content = buffer.toString('latin1');
    const streams = [];
    const re = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match;
    while ((match = re.exec(content)) !== null) {
        try {
            streams.push(zlib.inflateSync(Buffer.from(match[1], 'latin1')).toString('latin1'));
        } catch (error) {
            // No es un flujo comprimido
        }
    }
    return streams
        .map((stream) => [...stream.matchAll(/<([0-9a-fA-F]+)>/g)]
            .map((piece) => Buffer.from(piece[1], 'hex').toString('latin1'))
            .join(''))
        .join('\n');
};

describe('Stripe Checkout incrustado y webhook', () => {
    let app;
    let category;
    let user;
    let otherUser;
    let admin;
    let token;
    let otherToken;
    let adminToken;

    const createProduct = (overrides = {}) => Product.create({
        name: overrides.name || 'Producto de pruebas',
        description: 'Descripción de pruebas',
        price: overrides.price ?? 100,
        category: category._id,
        quantity: overrides.quantity ?? 5,
        ...overrides
    });

    const createCoupon = (overrides = {}) => Coupon.create({
        code: overrides.code || 'DIEZ',
        discount: overrides.discount ?? 10,
        type: overrides.type || 'percentage',
        expiryDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
        isActive: true,
        ...overrides
    });

    const createCheckout = (product, options = {}) => (
        request(app)
            .post('/api/stripe/create-checkout-session')
            .set('x-auth-token', options.token || token)
            .send({
                items: [{ product: product._id.toString(), quantity: options.quantity ?? 1 }],
                shippingAddress: options.shippingAddress || shippingAddress,
                couponCode: options.couponCode,
                expectedTotal: options.expectedTotal
            })
    );

    beforeAll(async () => {
        await mongoose.connect(process.env.MONGO_URL, { dbName: 'pruebas-stripe-checkout' });
        app = createApp();
        await Promise.all([Order.init(), Coupon.init(), Product.init(), Notification.init()]);

        category = await Category.create({ name: 'Categoría pagos' });
        user = await User.create({
            name: 'Usuario pagos',
            email: 'pagos@pruebas.test',
            password: 'inventada'
        });
        otherUser = await User.create({
            name: 'Otro usuario',
            email: 'otro@pruebas.test',
            password: 'inventada'
        });
        admin = await User.create({
            name: 'Admin pagos',
            email: 'admin-pagos@pruebas.test',
            password: 'inventada',
            role: 1
        });
        token = jwt.sign({ user: { id: user._id.toString(), role: 0 } }, process.env.JWT_SECRET);
        otherToken = jwt.sign({ user: { id: otherUser._id.toString(), role: 0 } }, process.env.JWT_SECRET);
        adminToken = jwt.sign({ user: { id: admin._id.toString(), role: 1 } }, process.env.JWT_SECRET);
    });

    beforeEach(async () => {
        process.env.STRIPE_SECRET_KEY = TEST_KEY;
        process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
        process.env.RESEND_API_KEY = 're_inventada_pruebas';
        process.env.FRONTEND_URL = 'http://localhost:5173';

        await Promise.all([
            Order.deleteMany({}),
            Product.deleteMany({}),
            Coupon.deleteMany({}),
            Counter.deleteMany({}),
            Notification.deleteMany({})
        ]);

        jest.spyOn(stripeService, 'createCheckoutSession').mockResolvedValue({
            id: 'cs_test_1',
            client_secret: 'cs_test_1_secret'
        });
        jest.spyOn(emailService, 'sendEmail').mockResolvedValue({
            success: true,
            messageId: 'email_1'
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });

    test('crear la sesión exige sesión de usuario', async () => {
        const product = await createProduct();
        const response = await request(app)
            .post('/api/stripe/create-checkout-session')
            .send({
                items: [{ product: product._id.toString(), quantity: 1 }],
                shippingAddress
            })
            .expect(401);

        expect(response.body).toHaveProperty('error');
        expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
        expect(await Order.countDocuments()).toBe(0);
    });

    test('la sesión cobra el importe calculado en el servidor, solo con tarjeta y modo incrustado', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        await createCoupon({ code: 'DIEZ', discount: 10 });

        const response = await createCheckout(product, {
            couponCode: 'DIEZ',
            expectedTotal: 90
        }).expect(200);

        expect(response.body.clientSecret).toBe('cs_test_1_secret');
        expect(response.body.sessionId).toBe('cs_test_1');
        expect(response.body.amount).toBe(9000);
        expect(response.body.totalPrice).toBe(90);

        const params = stripeService.createCheckoutSession.mock.calls[0][0];
        expect(params.ui_mode).toBe('embedded_page');
        expect(params.mode).toBe('payment');
        expect(params.currency).toBe('eur');
        expect(params.allowed_payment_method_types).toEqual(['card']);
        expect(params).not.toHaveProperty('payment_method_types');
        expect(params.line_items[0].quantity).toBe(1);
        expect(params.line_items[0].price_data.unit_amount).toBe(9000);
        expect(params.line_items[0].price_data.currency).toBe('eur');
        expect(params.metadata.orderId).toBe(response.body.orderId);
        expect(params.client_reference_id).toBe(response.body.orderId);
        expect(params.return_url).toBe(
            `http://localhost:5173/pedido-confirmado/${response.body.orderId}?session_id={CHECKOUT_SESSION_ID}`
        );

        const order = await Order.findById(response.body.orderId);
        expect(order.user.toString()).toBe(user._id.toString());
        expect(order.paymentStatus).toBe('pendiente');
        expect(order.paymentFlow).toBe('stripe_checkout');
        expect(order.stripeCheckoutSessionId).toBe('cs_test_1');
        expect(order.itemsPrice).toBe(100);
        expect(order.discountAmount).toBe(10);
        expect(order.totalPrice).toBe(90);
        expect(order.taxPrice).toBe(15.62);
        expect(order.pricingVersion).toBe(2);
        expect(order.invoiceNumber).toBeUndefined();
        expect(order.coupon.code).toBe('DIEZ');

        const afterProduct = await Product.findById(product._id);
        expect(afterProduct.quantity).toBe(4);
        const afterCoupon = await Coupon.findOne({ code: 'DIEZ' });
        expect(afterCoupon.usedCount).toBe(1);
        expect(emailService.sendEmail).not.toHaveBeenCalled();
    });

    test('cobra en Stripe el importe redondeado de un cupón porcentual con decimales', async () => {
        const product = await createProduct({ price: 19.99, quantity: 5 });
        await createCoupon({ code: 'DEC15', discount: 15.5 });

        const response = await createCheckout(product, {
            couponCode: 'DEC15',
            expectedTotal: 16.89
        }).expect(200);

        expect(response.body.amount).toBe(1689);
        expect(response.body.totalPrice).toBe(16.89);
        expect(response.body.breakdown.discountAmount).toBe(3.1);
        expect(response.body.breakdown.discountAmountCents).toBe(310);

        const params = stripeService.createCheckoutSession.mock.calls[0][0];
        expect(params.line_items[0].price_data.unit_amount).toBe(1689);

        const order = await Order.findById(response.body.orderId);
        expect(order.itemsPrice).toBe(19.99);
        expect(order.discountAmount).toBe(3.1);
        expect(order.totalPrice).toBe(16.89);
        expect(order.coupon.discount).toBe(15.5);
    });

    test('ignora precios, totales y descuentos que manda el navegador', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        await createCoupon({ code: 'DIEZ', discount: 10 });

        const response = await request(app)
            .post('/api/stripe/create-checkout-session')
            .set('x-auth-token', token)
            .send({
                items: [{ product: product._id.toString(), quantity: 1, price: 1, totalPrice: 1 }],
                shippingAddress,
                couponCode: 'DIEZ',
                amount: 1,
                totalPrice: 1,
                discountAmount: 100
            })
            .expect(200);

        const params = stripeService.createCheckoutSession.mock.calls[0][0];
        expect(params.line_items[0].price_data.unit_amount).toBe(9000);
        const order = await Order.findById(response.body.orderId);
        expect(order.totalPrice).toBe(90);
        expect(order.items[0].price).toBe(100);
    });

    test('rechaza total cambiado, importe bajo el mínimo y dirección inválida', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });

        const changed = await createCheckout(product, { expectedTotal: 121 }).expect(409);
        expect(changed.body.code).toBe('TOTAL_CHANGED');
        expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();

        const cheap = await createProduct({ name: 'Muy barato', price: 0.4, quantity: 5 });
        const below = await createCheckout(cheap).expect(400);
        expect(below.body.code).toBe('BELOW_STRIPE_MINIMUM');
        expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();

        const invalidAddress = await request(app)
            .post('/api/stripe/create-checkout-session')
            .set('x-auth-token', token)
            .send({
                items: [{ product: product._id.toString(), quantity: 1 }],
                shippingAddress: { fullName: 'Sin dirección' }
            })
            .expect(400);
        expect(invalidAddress.body.code).toBe('INVALID_SHIPPING_ADDRESS');
        expect(await Order.countDocuments()).toBe(0);
    });

    test('nadie puede consultar el pedido de otra persona', async () => {
        const product = await createProduct({ price: 100 });
        const created = await createCheckout(product).expect(200);

        await request(app)
            .get(`/api/order/${created.body.orderId}`)
            .set('x-auth-token', otherToken)
            .expect(403);

        const own = await request(app)
            .get(`/api/order/${created.body.orderId}`)
            .set('x-auth-token', token)
            .expect(200);
        expect(own.body.paymentStatus).toBe('pendiente');
    });

    test('un fallo de Stripe al crear la sesión devuelve error sin datos internos ni deja pedido huérfano', async () => {
        const product = await createProduct();
        stripeService.createCheckoutSession.mockRejectedValueOnce(new Error('clave secreta interna sk_test_no_mostrar'));
        const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        const response = await createCheckout(product).expect(502);
        expect(response.body.msg).toBeTruthy();
        expect(JSON.stringify(response.body)).not.toMatch(/sk_test_no_mostrar|stack|Error:/i);
        expect(consoleSpy.mock.calls.flat().join(' ')).not.toContain('sk_test_no_mostrar');
        expect(await Order.countDocuments()).toBe(0);
        const afterProduct = await Product.findById(product._id);
        expect(afterProduct.quantity).toBe(5);
    });

    test('el servidor rechaza claves reales sin imprimirlas', async () => {
        const product = await createProduct();
        process.env.STRIPE_SECRET_KEY = 'sk_live_clave_real_inventada_12345';
        const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        const response = await createCheckout(product).expect(503);
        expect(response.body.code).toBe('STRIPE_NOT_TEST_KEY');
        expect(response.body.msg).toMatch(/prueba/i);
        expect(JSON.stringify(response.body)).not.toContain('sk_live');
        expect(consoleSpy.mock.calls.flat().join(' ')).not.toContain('sk_live');
        expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
        expect(await Order.countDocuments()).toBe(0);
    });

    test('el cambio de estado crea el aviso sin emoji', async () => {
        process.env.RESEND_API_KEY = '';
        const product = await createProduct({ price: 100, quantity: 5 });
        const order = await Order.create({
            user: user._id,
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            shippingAddress,
            paymentMethod: 'tarjeta',
            paymentFlow: 'stripe_checkout',
            paymentStatus: 'pagado',
            orderStatus: 'confirmado',
            itemsPrice: 100,
            shippingPrice: 0,
            taxPrice: 0,
            totalPrice: 100
        });

        await request(app)
            .put(`/api/order/${order._id}/status`)
            .set('x-auth-token', adminToken)
            .send({ orderStatus: 'enviado' })
            .expect(200);

        const notifications = await Notification.find({ relatedOrder: order._id });
        expect(notifications).toHaveLength(1);
        expect(notifications[0].title).toBe('Tu pedido ha sido enviado');
        expect(notifications[0].title).not.toMatch(/[\p{Extended_Pictographic}\p{So}]/u);
    });

    test('un aviso firmado marca el pedido pagado, descuenta existencias, cuenta el cupón, asigna factura y manda correo', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const coupon = await createCoupon({ code: 'DIEZ', discount: 10 });
        const created = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);
        const orderId = created.body.orderId;

        const event = buildEvent({
            id: 'cs_test_1',
            amount_total: 9000,
            currency: 'eur',
            metadata: { orderId },
            payment_intent: 'pi_test_1'
        });

        await sendWebhook(app, event).expect(200);

        const order = await Order.findById(orderId);
        expect(order.paymentStatus).toBe('pagado');
        expect(order.paidAt).toBeInstanceOf(Date);
        expect(order.stripePaymentIntentId).toBe('pi_test_1');
        expect(order.invoiceNumber).toMatch(/^FAC-\d{4}-\d{6}$/);
        expect(order.items[0].stockStatus).toBe('done');

        const afterProduct = await Product.findById(product._id);
        expect(afterProduct.quantity).toBe(4);

        const afterCoupon = await Coupon.findById(coupon._id);
        expect(afterCoupon.usedCount).toBe(1);
        expect(afterCoupon.countedOrderIds.map(String)).toEqual([orderId]);

        expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
        const emailOptions = emailService.sendEmail.mock.calls[0][0];
        expect(emailOptions.to).toBe(user.email);

        const notifications = await Notification.find({ relatedOrder: orderId });
        expect(notifications).toHaveLength(1);
        expect(notifications[0].user.toString()).toBe(user._id.toString());
        expect(notifications[0].type).toBe('order_status');
        expect(notifications[0].title).toBe('Pedido confirmado');
        expect(notifications[0].message).toContain(order.orderNumber);
        expect(notifications[0].link).toBe('/dashboard/user');

        expect(await Order.countDocuments()).toBe(1);
    });

    test('avisos repetidos y a la vez no duplican pedido, existencias, cupón, factura ni correo', async () => {
        const product = await createProduct({ price: 100, quantity: 10 });
        const coupon = await createCoupon({ code: 'DIEZ', discount: 10 });
        const created = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);
        const orderId = created.body.orderId;
        const event = buildEvent({
            id: 'cs_test_1',
            amount_total: 9000,
            metadata: { orderId }
        });

        jest.spyOn(console, 'error').mockImplementation(() => {});
        const responses = await Promise.all([
            sendWebhook(app, event),
            sendWebhook(app, event),
            sendWebhook(app, event),
            sendWebhook(app, event)
        ]);
        // El aviso que gana la reserva termina con 200; los que llegan mientras tanto pueden pedir reintento.
        expect(responses.some((response) => response.status === 200)).toBe(true);
        expect(responses.every((response) => [200, 500].includes(response.status))).toBe(true);

        const first = await Order.findById(orderId);
        expect(first.paymentStatus).toBe('pagado');
        expect(first.invoiceNumber).toBeTruthy();

        await sendWebhook(app, event).expect(200);

        const order = await Order.findById(orderId);
        expect(order.invoiceNumber).toBe(first.invoiceNumber);
        expect(await Order.countDocuments()).toBe(1);
        expect((await Product.findById(product._id)).quantity).toBe(9);
        expect((await Coupon.findById(coupon._id)).usedCount).toBe(1);
        expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
        expect(await Notification.countDocuments({ relatedOrder: orderId })).toBe(1);
    });

    test('rechaza un aviso sin firma válida y no marca nada como pagado', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckout(product).expect(200);
        const orderId = created.body.orderId;
        const event = buildEvent({ metadata: { orderId } });

        await sendWebhook(app, event, { signature: 't=123,v1=deadbeef' }).expect(400);
        await sendWebhook(app, event, { signature: null }).expect(400);
        await sendWebhook(app, event, { secret: 'whsec_otro' }).expect(400);

        const order = await Order.findById(orderId);
        expect(order.paymentStatus).toBe('pendiente');
        expect(order.invoiceNumber).toBeUndefined();
        expect((await Product.findById(product._id)).quantity).toBe(4);
        expect(emailService.sendEmail).not.toHaveBeenCalled();
    });

    test('un evento sin pago confirmado no marca pagado; el aviso async de pago sí', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckout(product).expect(200);
        const orderId = created.body.orderId;

        const unpaid = buildEvent({
            metadata: { orderId },
            payment_status: 'unpaid'
        });
        await sendWebhook(app, unpaid).expect(200);

        let order = await Order.findById(orderId);
        expect(order.paymentStatus).toBe('pendiente');
        expect(order.invoiceNumber).toBeUndefined();
        expect((await Product.findById(product._id)).quantity).toBe(4);
        expect(emailService.sendEmail).not.toHaveBeenCalled();

        const asyncPaid = buildEvent(
            {
                metadata: { orderId },
                payment_status: 'paid'
            },
            'checkout.session.async_payment_succeeded'
        );
        await sendWebhook(app, asyncPaid).expect(200);

        order = await Order.findById(orderId);
        expect(order.paymentStatus).toBe('pagado');
        expect(order.invoiceNumber).toBeTruthy();
        expect((await Product.findById(product._id)).quantity).toBe(4);
    });

    test('una sesión caducada no cuenta como venta ni descuenta existencias', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckout(product).expect(200);
        const orderId = created.body.orderId;

        const expired = buildEvent(
            {
                metadata: { orderId },
                payment_status: 'unpaid',
                status: 'expired'
            },
            'checkout.session.expired'
        );
        await sendWebhook(app, expired).expect(200);

        const order = await Order.findById(orderId);
        expect(order.paymentStatus).toBe('rechazado');
        expect(order.invoiceNumber).toBeUndefined();
        expect((await Product.findById(product._id)).quantity).toBe(5);
        expect(emailService.sendEmail).not.toHaveBeenCalled();
    });

    test('pedido inexistente o importe que no coincide: no marca pagado y registra sin datos personales', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckout(product).expect(200);
        const orderId = created.body.orderId;
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        const unknown = buildEvent({
            id: 'cs_inexistente',
            metadata: { orderId: new mongoose.Types.ObjectId().toString() },
            customer_details: {
                email: 'persona@ejemplo.test',
                name: 'Persona Privada',
                address: { line1: 'Calle Privada 99' }
            }
        });
        await sendWebhook(app, unknown).expect(200);

        const mismatch = buildEvent({
            id: 'cs_test_1',
            amount_total: 5000,
            metadata: { orderId },
            customer_details: {
                email: 'persona@ejemplo.test',
                name: 'Persona Privada',
                address: { line1: 'Calle Privada 99' }
            }
        });
        await sendWebhook(app, mismatch).expect(200);

        const order = await Order.findById(orderId);
        expect(order.paymentStatus).toBe('pendiente');
        expect(order.invoiceNumber).toBeUndefined();
        expect((await Product.findById(product._id)).quantity).toBe(4);
        expect(emailService.sendEmail).not.toHaveBeenCalled();

        const logs = [...warnSpy.mock.calls, ...errorSpy.mock.calls].flat().join(' ');
        expect(logs).toContain(orderId);
        expect(logs).not.toContain('persona@ejemplo.test');
        expect(logs).not.toContain('Persona Privada');
        expect(logs).not.toContain('Calle Privada 99');
    });

    test('sin STRIPE_WEBHOOK_SECRET responde error claro y no da nada por pagado', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckout(product).expect(200);
        const orderId = created.body.orderId;
        const event = buildEvent({ metadata: { orderId } });
        delete process.env.STRIPE_WEBHOOK_SECRET;
        jest.spyOn(console, 'error').mockImplementation(() => {});

        const response = await sendWebhook(app, event).expect(503);
        expect(response.body.code).toBe('STRIPE_WEBHOOK_NOT_CONFIGURED');
        expect(response.body.error || response.body.msg).toMatch(/webhook/i);

        const order = await Order.findById(orderId);
        expect(order.paymentStatus).toBe('pendiente');
        expect(order.invoiceNumber).toBeUndefined();
        expect((await Product.findById(product._id)).quantity).toBe(4);
        expect(emailService.sendEmail).not.toHaveBeenCalled();
    });

    test('un fallo del correo no rompe el aviso y el reintento lo envía una sola vez', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckout(product).expect(200);
        const orderId = created.body.orderId;
        const event = buildEvent({ metadata: { orderId } });
        jest.spyOn(console, 'error').mockImplementation(() => {});

        emailService.sendEmail.mockRejectedValueOnce(new Error('correo caído'));
        await sendWebhook(app, event).expect(200);

        let order = await Order.findById(orderId);
        expect(order.paymentStatus).toBe('pagado');
        expect(order.confirmationEmailStatus).toBe('failed');
        expect(order.invoiceNumber).toBeTruthy();
        expect(order.fulfilledAt).toBeInstanceOf(Date);
        expect(emailService.sendEmail).toHaveBeenCalledTimes(1);

        emailService.sendEmail.mockResolvedValueOnce({ success: true, messageId: 'email_2' });
        await sendWebhook(app, event).expect(200);

        order = await Order.findById(orderId);
        expect(order.confirmationEmailStatus).toBe('sent');
        expect(emailService.sendEmail).toHaveBeenCalledTimes(2);

        await sendWebhook(app, event).expect(200);
        expect(emailService.sendEmail).toHaveBeenCalledTimes(2);
        expect((await Product.findById(product._id)).quantity).toBe(4);
    });

    test('si faltan existencias al pagar, no deja existencias negativas y el pedido pagado queda marcado', async () => {
        const product = await createProduct({ price: 100, quantity: 2 });
        const created = await createCheckout(product, { quantity: 2 }).expect(200);
        const orderId = created.body.orderId;

        // La reserva se liberó antes de tiempo y otra persona se llevó una unidad antes del aviso.
        await Product.updateOne(
            { _id: product._id },
            { $inc: { quantity: 2 }, $pull: { reservedOrderIds: orderId } }
        );
        await Product.updateOne({ _id: product._id }, { $set: { quantity: 1 } });

        const event = buildEvent({
            metadata: { orderId },
            amount_total: 20000
        });
        await sendWebhook(app, event).expect(200);

        const order = await Order.findById(orderId);
        expect(order.paymentStatus).toBe('pagado');
        expect(order.stockShortage).toBe(true);
        expect(order.stockShortageItems).toHaveLength(1);
        expect(order.stockShortageItems[0]).toMatchObject({
            product: product._id,
            requested: 2,
            available: 1
        });
        expect(order.invoiceNumber).toBeTruthy();
        expect(order.items[0].stockStatus).toBe('insufficient');
        expect((await Product.findById(product._id)).quantity).toBe(1);
        expect(emailService.sendEmail).toHaveBeenCalledTimes(1);

        await sendWebhook(app, event).expect(200);
        const after = await Order.findById(orderId);
        expect(after.stockShortageItems).toHaveLength(1);
        expect((await Product.findById(product._id)).quantity).toBe(1);
    });

    test('un descuento de existencias a medias no se repite al reintentar y un producto a 0 no es falta de existencias', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const created = await createCheckout(product, { quantity: 1 }).expect(200);
        const orderId = created.body.orderId;

        // La reserva ya restó la unidad al crear la sesión. Se simula que el proceso anterior
        // la convirtió en descuento y murió antes de marcar el artículo del pedido.
        await Product.updateOne(
            { _id: product._id },
            { $pull: { reservedOrderIds: orderId }, $addToSet: { stockDiscountedOrderIds: orderId } }
        );

        const event = buildEvent({ metadata: { orderId }, amount_total: 10000 });
        await sendWebhook(app, event).expect(200);

        const order = await Order.findById(orderId);
        expect(order.paymentStatus).toBe('pagado');
        expect(order.items[0].stockStatus).toBe('done');
        expect(order.stockShortage).toBe(false);
        expect(order.fulfilledAt).toBeInstanceOf(Date);

        const afterProduct = await Product.findById(product._id);
        expect(afterProduct.quantity).toBe(0);
        const rawProduct = await Product.collection.findOne({ _id: product._id });
        expect(rawProduct.stockDiscountedOrderIds.map(String)).toContain(orderId);

        const detail = await request(app).get(`/api/product/${product._id}`).expect(200);
        expect(detail.body).not.toHaveProperty('stockDiscountedOrderIds');
        const list = await request(app).get('/api/product/list?limit=100').expect(200);
        const adminList = await request(app)
            .get('/api/admin/products')
            .set('x-auth-token', adminToken)
            .expect(200);
        for (const body of [detail.body, list.body, adminList.body]) {
            expect(JSON.stringify(body)).not.toContain('stockDiscountedOrderIds');
        }
    });

    test('si la finalización queda a medias por una reserva abandonada, el aviso responde error y el reintento la completa', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const coupon = await createCoupon({ code: 'DIEZ', discount: 10 });
        const created = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);
        const orderId = created.body.orderId;
        const event = buildEvent({ metadata: { orderId }, amount_total: 9000 });
        jest.spyOn(console, 'error').mockImplementation(() => {});

        // Otro proceso reservó la factura y murió antes de asignarla.
        await Order.updateOne({ _id: orderId }, { $set: { invoiceClaimedAt: new Date() } });

        const failed = await sendWebhook(app, event);
        expect(failed.status).toBe(500);
        expect(failed.body).not.toHaveProperty('stack');

        let order = await Order.findById(orderId);
        expect(order.paymentStatus).toBe('pagado');
        expect(order.invoiceNumber).toBeUndefined();
        expect(order.fulfilledAt).toBeUndefined();
        expect(order.items[0].stockStatus).toBe('done');
        expect((await Product.findById(product._id)).quantity).toBe(4);
        expect((await Coupon.findById(coupon._id)).usedCount).toBe(1);
        expect(emailService.sendEmail).toHaveBeenCalledTimes(1);

        // Caduca la reserva y Stripe reintenta: completa la factura sin duplicar nada.
        await Order.updateOne(
            { _id: orderId },
            { $set: { invoiceClaimedAt: new Date(Date.now() - 2 * 60 * 1000) } }
        );
        await sendWebhook(app, event).expect(200);

        order = await Order.findById(orderId);
        expect(order.invoiceNumber).toMatch(/^FAC-\d{4}-\d{6}$/);
        expect(order.fulfilledAt).toBeInstanceOf(Date);
        expect((await Product.findById(product._id)).quantity).toBe(4);
        expect((await Coupon.findById(coupon._id)).usedCount).toBe(1);
        expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
    });

    test('si el correo está reservado por otro proceso no da por terminado el aviso hasta completarlo', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckout(product).expect(200);
        const orderId = created.body.orderId;
        const event = buildEvent({ metadata: { orderId } });
        jest.spyOn(console, 'error').mockImplementation(() => {});

        await Order.updateOne(
            { _id: orderId },
            { $set: { confirmationEmailStatus: 'claimed', confirmationEmailClaimedAt: new Date() } }
        );

        const failed = await sendWebhook(app, event);
        expect(failed.status).toBe(500);

        let order = await Order.findById(orderId);
        expect(order.fulfilledAt).toBeUndefined();
        expect(order.invoiceNumber).toBeTruthy();
        expect(order.items[0].stockStatus).toBe('done');
        expect(emailService.sendEmail).not.toHaveBeenCalled();

        await Order.updateOne(
            { _id: orderId },
            { $set: { confirmationEmailClaimedAt: new Date(Date.now() - 2 * 60 * 1000) } }
        );
        await sendWebhook(app, event).expect(200);

        order = await Order.findById(orderId);
        expect(order.fulfilledAt).toBeInstanceOf(Date);
        expect(order.confirmationEmailStatus).toBe('sent');
        expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
    });

    test('la factura solo se genera para pedidos stripe_checkout pagados; los antiguos siguen generándose', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckout(product).expect(200);
        const orderId = created.body.orderId;

        const pending = await request(app)
            .get(`/api/order/${orderId}/invoice`)
            .set('x-auth-token', token)
            .expect(409);
        expect(pending.body.code).toBe('ORDER_NOT_PAID');
        expect(pending.body.msg).toMatch(/pagado/i);
        expect(JSON.stringify(pending.body)).not.toMatch(/stack|Mongo|Error:/i);
        expect(pending.headers['content-type']).not.toMatch(/application\/pdf/);

        const sendPending = await request(app)
            .post(`/api/order/${orderId}/send-invoice`)
            .set('x-auth-token', token)
            .expect(409);
        expect(sendPending.body.code).toBe('ORDER_NOT_PAID');

        await Order.updateOne({ _id: orderId }, { $set: { paymentStatus: 'rechazado' } });
        await request(app)
            .get(`/api/order/${orderId}/invoice`)
            .set('x-auth-token', token)
            .expect(409);

        await sendWebhook(app, buildEvent({ metadata: { orderId } })).expect(200);
        const paidInvoice = await request(app)
            .get(`/api/order/${orderId}/invoice`)
            .set('x-auth-token', token)
            .expect(200);
        expect(paidInvoice.headers['content-type']).toMatch(/application\/pdf/);

        const legacy = await Order.create({
            user: user._id,
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100 }],
            shippingAddress,
            paymentMethod: 'transferencia',
            paymentStatus: 'pendiente',
            itemsPrice: 100,
            shippingPrice: 0,
            taxPrice: 17.36,
            totalPrice: 100,
            pricingVersion: 2
        });
        const legacyInvoice = await request(app)
            .get(`/api/order/${legacy._id}/invoice`)
            .set('x-auth-token', token)
            .expect(200);
        expect(legacyInvoice.headers['content-type']).toMatch(/application\/pdf/);
    });

    test('los números de factura no se repiten con pagos a la vez y el PDF usa ese número', async () => {
        const product = await createProduct({ price: 100, quantity: 50 });
        const orderIds = [];

        for (let i = 0; i < 5; i += 1) {
            const order = await Order.create({
                user: user._id,
                items: [{
                    product: product._id,
                    name: product.name,
                    quantity: 1,
                    price: 100,
                    stockStatus: 'pending'
                }],
                shippingAddress,
                paymentMethod: 'tarjeta',
                paymentFlow: 'stripe_checkout',
                paymentStatus: 'pendiente',
                itemsPrice: 100,
                shippingPrice: 0,
                taxPrice: 17.36,
                totalPrice: 100,
                stripeCheckoutSessionId: `cs_test_${i}`
            });
            orderIds.push(order._id.toString());
        }

        const responses = await Promise.all(orderIds.map((orderId, index) => sendWebhook(
            app,
            buildEvent({
                id: `cs_test_${index}`,
                amount_total: 10000,
                metadata: { orderId }
            })
        )));
        expect(responses.every((response) => response.status === 200)).toBe(true);

        const orders = await Order.find({ _id: { $in: orderIds } });
        const invoiceNumbers = orders.map((order) => order.invoiceNumber);
        expect(invoiceNumbers.every((number) => /^FAC-\d{4}-\d{6}$/.test(number))).toBe(true);
        expect(new Set(invoiceNumbers).size).toBe(5);

        const year = new Date().getFullYear();
        expect(invoiceNumbers.sort()).toEqual([
            `FAC-${year}-000001`,
            `FAC-${year}-000002`,
            `FAC-${year}-000003`,
            `FAC-${year}-000004`,
            `FAC-${year}-000005`
        ]);

        const pdf = await generateInvoice(orders[0]);
        expect(invoicePdfText(pdf)).toContain(orders[0].invoiceNumber);
        expect((await Product.findById(product._id)).quantity).toBe(45);
    });

    test('las estadísticas no cuentan pedidos pendientes o abandonados y sí los antiguos', async () => {
        const now = new Date();
        const orderBase = (overrides) => ({
            user: user._id,
            items: [{
                product: new mongoose.Types.ObjectId(),
                name: overrides.itemName || 'Producto',
                quantity: overrides.quantity ?? 1,
                price: overrides.totalPrice
            }],
            shippingAddress,
            paymentMethod: 'tarjeta',
            pricingVersion: 2,
            discountAmount: 0,
            itemsPrice: overrides.totalPrice,
            shippingPrice: 0,
            taxPrice: 0,
            totalPrice: overrides.totalPrice,
            orderStatus: 'pendiente',
            createdAt: now,
            updatedAt: now,
            ...overrides
        });

        await Order.collection.insertMany([
            orderBase({
                orderNumber: 'ORD-PENDIENTE-CHECKOUT',
                itemName: 'Pendiente checkout',
                totalPrice: 100,
                paymentFlow: 'stripe_checkout',
                paymentStatus: 'pendiente',
                quantity: 1
            }),
            orderBase({
                orderNumber: 'ORD-PAGADO-CHECKOUT',
                itemName: 'Pagado checkout',
                totalPrice: 200,
                paymentFlow: 'stripe_checkout',
                paymentStatus: 'pagado',
                quantity: 2
            }),
            // Pedido antiguo: sin paymentFlow ni campos nuevos.
            {
                user: user._id,
                items: [{
                    product: new mongoose.Types.ObjectId(),
                    name: 'Antiguo pendiente',
                    quantity: 3,
                    price: 50
                }],
                shippingAddress,
                paymentMethod: 'transferencia',
                paymentStatus: 'pendiente',
                discountAmount: 0,
                itemsPrice: 50,
                shippingPrice: 0,
                taxPrice: 10.5,
                totalPrice: 50,
                orderStatus: 'pendiente',
                orderNumber: 'ORD-ANTIGUO-1',
                createdAt: now,
                updatedAt: now
            },
            orderBase({
                orderNumber: 'ORD-CANCELADO',
                itemName: 'Cancelado',
                totalPrice: 999,
                paymentFlow: 'stripe_checkout',
                paymentStatus: 'pagado',
                orderStatus: 'cancelado',
                quantity: 1
            })
        ]);

        const response = await request(app)
            .get('/api/admin/sales-stats?period=30')
            .set('x-auth-token', adminToken)
            .expect(200);

        expect(response.body.summary.totalOrders).toBe(2);
        expect(response.body.summary.totalRevenue).toBe(250);
        expect(response.body.salesByDay).toHaveLength(1);
        expect(response.body.salesByDay[0].count).toBe(2);
        expect(response.body.salesByDay[0].revenue).toBe(250);

        const quantities = response.body.topProducts.reduce((sum, item) => sum + item.quantity, 0);
        expect(quantities).toBe(5);
    });
});
