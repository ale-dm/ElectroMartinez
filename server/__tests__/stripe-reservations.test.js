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
const couponRoutes = require('../routes/coupon.route');
const stripeService = require('../services/stripeService');
const emailService = require('../services/emailService');
const {
    reserveOrderReservation,
    releaseOrderReservation
} = require('../services/reservationService');
const {
    releaseExpiredReservations,
    startReservationCleanup,
    stopReservationCleanup
} = require('../services/reservationCleanupService');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Category = require('../models/Category');
const Coupon = require('../models/Coupon');
const Counter = require('../models/Counter');
const User = require('../models/User');

const WEBHOOK_SECRET = 'whsec_inventado_reservas';
const TEST_KEY = 'sk_test_inventada_reservas';

const createApp = () => {
    const app = express();
    app.use('/api/stripe/webhook', webhookRoutes);
    app.use(express.json());
    app.use('/api/stripe', stripeRoutes);
    app.use('/api/order', orderRoutes);
    app.use('/api/admin', adminRoutes);
    app.use('/api/product', productRoutes);
    app.use('/api/coupon', couponRoutes);
    return app;
};

const shippingAddress = {
    fullName: 'Cliente Reservas',
    address: 'Calle Reserva 1',
    city: 'Ciudad Prueba',
    postalCode: '28001',
    country: 'España',
    phone: '600000001',
    email: 'reservas@pruebas.test'
};

const signPayload = (payload, secret = WEBHOOK_SECRET) => {
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = crypto
        .createHmac('sha256', secret)
        .update(`${timestamp}.${payload}`)
        .digest('hex');
    return `t=${timestamp},v1=${signature}`;
};

const sendWebhook = (app, event) => {
    const payload = JSON.stringify(event);
    return request(app)
        .post('/api/stripe/webhook')
        .set('Content-Type', 'application/json')
        .set('stripe-signature', signPayload(payload))
        .send(payload);
};

const buildEvent = (session = {}, type = 'checkout.session.completed') => ({
    id: `evt_${type}`,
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

const waitUntil = async (predicate, timeoutMs = 1500) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (await predicate()) return true;
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return false;
};

describe('Reservas de existencias y cupón (#45)', () => {
    let app;
    let category;
    let user;
    let otherUser;
    let admin;
    let token;
    let otherToken;
    let adminToken;

    const createProduct = (overrides = {}) => Product.create({
        name: overrides.name || 'Producto reservas',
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
                items: Array.isArray(options.items)
                    ? options.items
                    : [{ product: product._id.toString(), quantity: options.quantity ?? 1 }],
                shippingAddress: options.shippingAddress || shippingAddress,
                couponCode: options.couponCode,
                expectedTotal: options.expectedTotal
            })
    );

    const getInternalOrder = (orderId) => Order.findById(orderId)
        .select('+reservationStatus +reservedUntil +stripeCheckoutClientSecret +stripeCheckoutExpiresAt');

    const getRawProduct = (productId) => Product.findById(productId)
        .select('+reservedOrderIds +stockDiscountedOrderIds');

    const getRawCoupon = (couponId) => Coupon.findById(couponId)
        .select('+reservedOrderIds');

    beforeAll(async () => {
        await mongoose.connect(process.env.MONGO_URL, { dbName: 'pruebas-reservas' });
        app = createApp();
        await Promise.all([Order.init(), Coupon.init(), Product.init()]);

        category = await Category.create({ name: 'Categoría reservas' });
        user = await User.create({
            name: 'Usuario reservas',
            email: 'reservas-usuario@pruebas.test',
            password: 'inventada'
        });
        otherUser = await User.create({
            name: 'Otro usuario reservas',
            email: 'reservas-otro@pruebas.test',
            password: 'inventada'
        });
        admin = await User.create({
            name: 'Admin reservas',
            email: 'reservas-admin@pruebas.test',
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
        process.env.RESEND_API_KEY = '';
        process.env.FRONTEND_URL = 'http://localhost:5173';

        await Promise.all([
            Order.deleteMany({}),
            Product.deleteMany({}),
            Coupon.deleteMany({}),
            Counter.deleteMany({})
        ]);

        let sessionCounter = 0;
        jest.spyOn(stripeService, 'createCheckoutSession').mockImplementation(async (params) => {
            sessionCounter += 1;
            const expiresAt = typeof params.expires_at === 'number'
                ? params.expires_at
                : Math.floor(Date.now() / 1000) + 35 * 60;
            return {
                id: `cs_test_${sessionCounter}`,
                client_secret: `cs_test_${sessionCounter}_secret`,
                expires_at: expiresAt
            };
        });
        jest.spyOn(stripeService, 'retrieveCheckoutSession').mockResolvedValue({
            id: 'cs_test_1',
            status: 'open',
            payment_status: 'unpaid'
        });
        jest.spyOn(stripeService, 'expireCheckoutSession').mockResolvedValue({
            id: 'cs_test_1',
            status: 'expired',
            payment_status: 'unpaid'
        });
        jest.spyOn(emailService, 'sendEmail').mockResolvedValue({
            success: true,
            messageId: 'email_1'
        });
    });

    afterEach(() => {
        stopReservationCleanup();
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });

    test('aparta existencias y cupón al crear la sesión y no enseña campos internos en la API', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 2 });
        const nowSeconds = Math.floor(Date.now() / 1000);

        const response = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);

        const params = stripeService.createCheckoutSession.mock.calls[0][0];
        expect(params.allowed_payment_method_types).toEqual(['card']);
        expect(params).not.toHaveProperty('payment_method_types');
        expect(params.expires_at).toBeGreaterThanOrEqual(nowSeconds + 30 * 60);
        expect(params.expires_at).toBeLessThanOrEqual(nowSeconds + 24 * 60 * 60);

        const afterProduct = await getRawProduct(product._id);
        expect(afterProduct.quantity).toBe(4);
        expect(afterProduct.reservedOrderIds.map(String)).toContain(response.body.orderId);
        expect(afterProduct.stockDiscountedOrderIds).toBeUndefined();

        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(1);
        expect(afterCoupon.reservedOrderIds.map(String)).toEqual([response.body.orderId]);
        expect(afterCoupon.countedOrderIds).toEqual([]);

        const internalOrder = await getInternalOrder(response.body.orderId);
        expect(internalOrder.reservationStatus).toBe('active');
        expect(internalOrder.reservedUntil.getTime()).toBeGreaterThan(Date.now() + 30 * 60 * 1000);
        expect(internalOrder.stripeCheckoutClientSecret).toBe('cs_test_1_secret');
        expect(internalOrder.stripeCheckoutExpiresAt).toBeInstanceOf(Date);

        const orderDetail = await request(app)
            .get(`/api/order/${response.body.orderId}`)
            .set('x-auth-token', token)
            .expect(200);
        const productDetail = await request(app)
            .get(`/api/product/${product._id}`)
            .expect(200);
        const adminProducts = await request(app)
            .get('/api/admin/products')
            .set('x-auth-token', adminToken)
            .expect(200);
        const adminCoupons = await request(app)
            .get('/api/coupon/admin')
            .set('x-auth-token', adminToken)
            .expect(200);

        for (const body of [response.body, orderDetail.body, productDetail.body, adminProducts.body, adminCoupons.body]) {
            const text = JSON.stringify(body);
            expect(text).not.toContain('reservedOrderIds');
            expect(text).not.toContain('reservationStatus');
            expect(text).not.toContain('reservedUntil');
            expect(text).not.toContain('stripeCheckoutClientSecret');
            expect(text).not.toContain('stripeCheckoutExpiresAt');
        }
    });

    test('dos compras a la vez de la última unidad: solo una sigue adelante', async () => {
        const product = await createProduct({ quantity: 1 });

        const [first, second] = await Promise.all([
            createCheckout(product, { token }),
            createCheckout(product, { token: otherToken })
        ]);

        const statuses = [first.status, second.status].sort();
        expect(statuses).toEqual([200, 400]);
        const loser = first.status === 400 ? first : second;
        expect(loser.body.code).toBe('INSUFFICIENT_STOCK');
        expect(loser.body.msg).toMatch(/stock insuficiente|existencias/i);
        expect(JSON.stringify(loser.body)).not.toMatch(/stack|Mongo|ObjectId|reservedOrderIds/i);

        expect(await Order.countDocuments()).toBe(1);
        const afterProduct = await getRawProduct(product._id);
        expect(afterProduct.quantity).toBe(0);
        expect(afterProduct.reservedOrderIds).toHaveLength(1);
    });

    test('varias compras a la vez no superan el límite de usos del cupón', async () => {
        const product = await createProduct({ price: 100, quantity: 10 });
        const coupon = await createCoupon({ code: 'UNO', usageLimit: 1 });

        const [first, second] = await Promise.all([
            createCheckout(product, { token, couponCode: 'UNO', expectedTotal: 90 }),
            createCheckout(product, { token: otherToken, couponCode: 'UNO', expectedTotal: 90 })
        ]);

        const statuses = [first.status, second.status].sort();
        expect(statuses).toEqual([200, 400]);
        const loser = first.status === 400 ? first : second;
        const winner = first.status === 200 ? first : second;
        expect(loser.body.code).toBe('COUPON_EXHAUSTED');
        expect(loser.body.msg).toMatch(/límite de uso/i);
        expect(JSON.stringify(loser.body)).not.toMatch(/stack|Mongo|ObjectId|reservedOrderIds/i);

        expect(await Order.countDocuments()).toBe(1);
        const afterProduct = await getRawProduct(product._id);
        expect(afterProduct.quantity).toBe(9);
        expect(afterProduct.reservedOrderIds.map(String)).toEqual([winner.body.orderId]);
        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(1);
        expect(afterCoupon.reservedOrderIds.map(String)).toEqual([winner.body.orderId]);
    });

    test('sin existencias o sin usos del cupón se dice antes de pagar con error claro', async () => {
        const lastOne = await createProduct({ name: 'Última unidad', quantity: 1 });
        await createCheckout(lastOne, { token }).expect(200);

        const noStock = await createCheckout(lastOne, { token: otherToken });
        expect(noStock.status).toBe(400);
        expect(noStock.body.code).toBe('INSUFFICIENT_STOCK');
        expect(JSON.stringify(noStock.body)).not.toMatch(/stack|Mongo|ObjectId|reservedOrderIds/i);

        const quoteNoStock = await request(app)
            .post('/api/order/quote')
            .send({ items: [{ product: lastOne._id.toString(), quantity: 1 }] })
            .expect(400);
        expect(quoteNoStock.body.code).toBe('INSUFFICIENT_STOCK');

        const product = await createProduct({ price: 100, quantity: 5 });
        const coupon = await createCoupon({ code: 'AGOTADO45', usageLimit: 1, usedCount: 1 });
        const noCoupon = await createCheckout(product, { token: otherToken, couponCode: 'AGOTADO45' });
        expect(noCoupon.status).toBe(400);
        expect(noCoupon.body.code).toBe('COUPON_EXHAUSTED');
        expect(noCoupon.body.msg).toMatch(/límite de uso/i);
        expect(JSON.stringify(noCoupon.body)).not.toMatch(/stack|Mongo|ObjectId|reservedOrderIds/i);
        expect((await Coupon.findById(coupon._id)).usedCount).toBe(1);
        expect(await Order.countDocuments()).toBe(1);
    });

    test('una reserva vencida se libera aunque no llegue ningún aviso de Stripe', async () => {
        const product = await createProduct({ quantity: 1 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 1 });
        const created = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);
        const orderId = created.body.orderId;

        await Order.updateOne(
            { _id: orderId },
            { $set: { reservedUntil: new Date(Date.now() - 60 * 1000) } }
        );

        const results = await releaseExpiredReservations();
        expect(results).toEqual([{ orderId, outcome: 'released_expired_session' }]);
        expect(stripeService.retrieveCheckoutSession).toHaveBeenCalledWith('cs_test_1');
        expect(stripeService.expireCheckoutSession).toHaveBeenCalledWith('cs_test_1');

        const afterProduct = await getRawProduct(product._id);
        expect(afterProduct.quantity).toBe(1);
        expect(afterProduct.reservedOrderIds).toHaveLength(0);
        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(0);
        expect(afterCoupon.reservedOrderIds).toHaveLength(0);

        const order = await getInternalOrder(orderId);
        expect(order.paymentStatus).toBe('rechazado');
        expect(order.reservationStatus).toBe('released');
    });

    test('si Stripe no responde durante la limpieza no se libera a ciegas y se reintenta', async () => {
        const product = await createProduct({ quantity: 1 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 1 });
        const created = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);
        const orderId = created.body.orderId;
        await Order.updateOne(
            { _id: orderId },
            { $set: { reservedUntil: new Date(Date.now() - 60 * 1000) } }
        );

        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        stripeService.retrieveCheckoutSession.mockRejectedValueOnce(new Error('Stripe caído'));

        const first = await releaseExpiredReservations();
        expect(first).toEqual([{ orderId, outcome: 'skipped_stripe_error' }]);
        expect((await getRawProduct(product._id)).quantity).toBe(0);
        expect((await getRawCoupon(coupon._id)).usedCount).toBe(1);
        expect((await getInternalOrder(orderId)).reservationStatus).toBe('active');

        // Si caducar falla y Stripe sigue sin confirmar el pago, tampoco se libera a ciegas.
        stripeService.retrieveCheckoutSession.mockResolvedValue({
            id: 'cs_test_1',
            status: 'open',
            payment_status: 'unpaid'
        });
        stripeService.expireCheckoutSession.mockRejectedValueOnce(new Error('Timeout'));
        const second = await releaseExpiredReservations();
        expect(second).toEqual([{ orderId, outcome: 'skipped_stripe_error' }]);
        expect((await getRawProduct(product._id)).quantity).toBe(0);

        // Al volver Stripe, el siguiente intento sí libera.
        const third = await releaseExpiredReservations();
        expect(third).toEqual([{ orderId, outcome: 'released_expired_session' }]);
        expect((await getRawProduct(product._id)).quantity).toBe(1);
        expect((await getRawCoupon(coupon._id)).usedCount).toBe(0);
        expect(errorSpy).toHaveBeenCalled();
    });

    test('sin clave de Stripe la limpieza no tumba el servidor ni libera a ciegas', async () => {
        const product = await createProduct({ quantity: 1 });
        const created = await createCheckout(product).expect(200);
        const orderId = created.body.orderId;
        await Order.updateOne(
            { _id: orderId },
            { $set: { reservedUntil: new Date(Date.now() - 60 * 1000) } }
        );

        delete process.env.STRIPE_SECRET_KEY;
        stripeService.retrieveCheckoutSession.mockRestore();
        let results;
        await expect((async () => {
            results = await releaseExpiredReservations();
        })()).resolves.toBeUndefined();

        expect(results).toEqual([{ orderId, outcome: 'skipped_no_stripe' }]);
        expect((await getRawProduct(product._id)).quantity).toBe(0);
        expect((await getInternalOrder(orderId)).reservationStatus).toBe('active');
    });

    test('la limpieza no libera un pago confirmado: lo finaliza sin restar dos veces', async () => {
        const product = await createProduct({ price: 100, quantity: 2 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 1 });
        const created = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);
        const orderId = created.body.orderId;
        await Order.updateOne(
            { _id: orderId },
            { $set: { reservedUntil: new Date(Date.now() - 60 * 1000) } }
        );

        stripeService.retrieveCheckoutSession.mockResolvedValue({
            id: 'cs_test_1',
            status: 'complete',
            payment_status: 'paid',
            amount_total: 9000,
            currency: 'eur',
            payment_intent: 'pi_test_1',
            metadata: { orderId }
        });

        const results = await releaseExpiredReservations();
        expect(results).toEqual([{ orderId, outcome: 'paid' }]);
        expect(stripeService.expireCheckoutSession).not.toHaveBeenCalled();

        const order = await getInternalOrder(orderId);
        expect(order.paymentStatus).toBe('pagado');
        expect(order.reservationStatus).toBe('confirmed');
        expect(order.invoiceNumber).toMatch(/^FAC-\d{4}-\d{6}$/);
        expect(order.fulfilledAt).toBeInstanceOf(Date);

        const afterProduct = await getRawProduct(product._id);
        expect(afterProduct.quantity).toBe(1);
        expect(afterProduct.reservedOrderIds).toHaveLength(0);
        expect(afterProduct.stockDiscountedOrderIds.map(String)).toContain(orderId);
        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(1);
        expect(afterCoupon.reservedOrderIds).toHaveLength(0);
        expect(afterCoupon.countedOrderIds.map(String)).toEqual([orderId]);
        expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
    });

    test('un pago confirmado tarde tras liberar la reserva nunca se pierde ni deja existencias negativas', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const created = await createCheckout(product).expect(200);
        const orderId = created.body.orderId;

        await sendWebhook(app, buildEvent(
            { id: 'cs_test_1', metadata: { orderId }, payment_status: 'unpaid', status: 'expired' },
            'checkout.session.expired'
        )).expect(200);
        expect((await getRawProduct(product._id)).quantity).toBe(1);
        expect((await Order.findById(orderId)).paymentStatus).toBe('rechazado');

        await sendWebhook(app, buildEvent({
            id: 'cs_test_1',
            metadata: { orderId },
            amount_total: 10000
        })).expect(200);

        const order = await getInternalOrder(orderId);
        expect(order.paymentStatus).toBe('pagado');
        expect(order.invoiceNumber).toBeTruthy();
        expect(order.fulfilledAt).toBeInstanceOf(Date);
        expect((await getRawProduct(product._id)).quantity).toBe(0);

        // Si ya no queda existencia, el pago tardío queda pagado y marcado, nunca en negativo.
        const secondProduct = await createProduct({ name: 'Sin stock final', price: 100, quantity: 1 });
        const second = await createCheckout(secondProduct, { token: otherToken }).expect(200);
        const secondOrderId = second.body.orderId;

        await sendWebhook(app, buildEvent(
            { id: second.body.sessionId, metadata: { orderId: secondOrderId }, payment_status: 'unpaid', status: 'expired' },
            'checkout.session.expired'
        )).expect(200);
        await Product.updateOne({ _id: secondProduct._id }, { $set: { quantity: 0 } });
        await sendWebhook(app, buildEvent({
            id: second.body.sessionId,
            metadata: { orderId: secondOrderId },
            amount_total: 10000
        })).expect(200);

        const secondOrder = await getInternalOrder(secondOrderId);
        expect(secondOrder.paymentStatus).toBe('pagado');
        expect(secondOrder.stockShortage).toBe(true);
        expect(secondOrder.items[0].stockStatus).toBe('insufficient');
        expect(secondOrder.fulfilledAt).toBeInstanceOf(Date);
        expect((await Product.findById(secondProduct._id)).quantity).toBe(0);
    });

    test('la sesión caducada o el pago fallido liberan existencias y cupón; liberar dos veces no repone dos veces', async () => {
        const product = await createProduct({ quantity: 4 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 2 });
        const created = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);
        const orderId = created.body.orderId;

        await releaseOrderReservation(orderId);
        await releaseOrderReservation(orderId);
        expect((await getRawProduct(product._id)).quantity).toBe(4);
        expect((await getRawCoupon(coupon._id)).usedCount).toBe(0);

        // Los avisos repetidos de sesión caducada tampoco reponen dos veces.
        const expired = buildEvent(
            { id: 'cs_test_1', metadata: { orderId }, payment_status: 'unpaid', status: 'expired' },
            'checkout.session.expired'
        );
        await sendWebhook(app, expired).expect(200);
        await sendWebhook(app, expired).expect(200);
        expect((await getRawProduct(product._id)).quantity).toBe(4);
        expect((await getRawCoupon(coupon._id)).usedCount).toBe(0);
        expect((await getInternalOrder(orderId)).reservationStatus).toBe('released');

        // Pago fallido diferido.
        const failedProduct = await createProduct({ name: 'Pago fallido', quantity: 2 });
        const failedCoupon = await createCoupon({ code: 'FALLO', usageLimit: 1 });
        const failedCheckout = await createCheckout(failedProduct, {
            token: otherToken,
            couponCode: 'FALLO'
        }).expect(200);
        const failedId = failedCheckout.body.orderId;
        await sendWebhook(app, buildEvent(
            {
                id: failedCheckout.body.sessionId,
                metadata: { orderId: failedId },
                payment_status: 'unpaid',
                status: 'complete'
            },
            'checkout.session.async_payment_failed'
        )).expect(200);

        expect((await getRawProduct(failedProduct._id)).quantity).toBe(2);
        expect((await getRawCoupon(failedCoupon._id)).usedCount).toBe(0);
        const failedOrder = await getInternalOrder(failedId);
        expect(failedOrder.paymentStatus).toBe('rechazado');
        expect(failedOrder.reservationStatus).toBe('released');
    });

    test('reservar, confirmar y liberar aguantan un fallo a medias y su reintento', async () => {
        const productA = await createProduct({ name: 'Producto A', price: 100, quantity: 2 });
        const productB = await createProduct({ name: 'Producto B', price: 50, quantity: 2 });
        const coupon = await createCoupon({ code: 'MEDIO', discount: 10, usageLimit: 2 });
        const created = await createCheckout(productA, {
            couponCode: 'MEDIO',
            items: [
                { product: productA._id.toString(), quantity: 1 },
                { product: productB._id.toString(), quantity: 1 }
            ],
            expectedTotal: 135
        }).expect(200);
        const orderId = created.body.orderId;

        // Fallo a medias al liberar: el primer producto ya se había liberado.
        await Product.updateOne(
            { _id: productA._id },
            { $inc: { quantity: 1 }, $pull: { reservedOrderIds: orderId } }
        );
        await releaseOrderReservation(orderId);

        expect((await getRawProduct(productA._id)).quantity).toBe(2);
        expect((await getRawProduct(productB._id)).quantity).toBe(2);
        expect((await getRawProduct(productB._id)).reservedOrderIds).toHaveLength(0);
        expect((await getRawCoupon(coupon._id)).usedCount).toBe(0);

        // Fallo a medias al confirmar: un producto ya está convertido en descuento hecho.
        const productC = await createProduct({ name: 'Producto C', price: 100, quantity: 2 });
        const productD = await createProduct({ name: 'Producto D', price: 50, quantity: 2 });
        const coupon2 = await createCoupon({ code: 'MEDIO2', discount: 10, usageLimit: 2 });
        const checkout2 = await createCheckout(productC, {
            token: otherToken,
            couponCode: 'MEDIO2',
            items: [
                { product: productC._id.toString(), quantity: 1 },
                { product: productD._id.toString(), quantity: 1 }
            ],
            expectedTotal: 135
        }).expect(200);
        const orderId2 = checkout2.body.orderId;

        await Product.updateOne(
            { _id: productC._id },
            { $pull: { reservedOrderIds: orderId2 }, $addToSet: { stockDiscountedOrderIds: orderId2 } }
        );
        await sendWebhook(app, buildEvent({
            id: checkout2.body.sessionId,
            metadata: { orderId: orderId2 },
            amount_total: 13500
        })).expect(200);

        const order2 = await getInternalOrder(orderId2);
        expect(order2.paymentStatus).toBe('pagado');
        expect(order2.fulfilledAt).toBeInstanceOf(Date);
        expect((await getRawProduct(productC._id)).quantity).toBe(1);
        expect((await getRawProduct(productD._id)).quantity).toBe(1);
        expect((await getRawProduct(productD._id)).reservedOrderIds).toHaveLength(0);
        expect((await getRawCoupon(coupon2._id)).usedCount).toBe(1);
        expect((await getRawCoupon(coupon2._id)).countedOrderIds.map(String)).toEqual([orderId2]);

        // Fallo a medias al reservar: el cupón ya no tiene usos y se deshace lo apartado.
        const productE = await createProduct({ name: 'Producto E', price: 100, quantity: 2 });
        const exhausted = await createCoupon({ code: 'SINUSO', usageLimit: 1, usedCount: 1 });
        const partialOrder = await Order.create({
            user: user._id,
            items: [{
                product: productE._id,
                name: productE.name,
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
            taxPrice: 0,
            totalPrice: 100,
            pricingVersion: 2,
            coupon: { code: 'SINUSO', discount: 10, type: 'percentage' }
        });

        await expect(reserveOrderReservation(partialOrder)).rejects.toMatchObject({
            code: 'COUPON_EXHAUSTED'
        });
        expect((await getRawProduct(productE._id)).quantity).toBe(2);
        expect((await getRawProduct(productE._id)).reservedOrderIds).toHaveLength(0);
        expect((await getRawCoupon(exhausted._id)).usedCount).toBe(1);
        expect((await getRawCoupon(exhausted._id)).reservedOrderIds || []).toHaveLength(0);
    });

    test('reintentar el pago con el mismo carrito no aparta dos veces', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 1 });

        const first = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);
        const second = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);

        expect(second.body.orderId).toBe(first.body.orderId);
        expect(second.body.sessionId).toBe(first.body.sessionId);
        expect(second.body.clientSecret).toBe(first.body.clientSecret);
        expect(stripeService.createCheckoutSession).toHaveBeenCalledTimes(1);
        expect(await Order.countDocuments()).toBe(1);

        const afterProduct = await getRawProduct(product._id);
        expect(afterProduct.quantity).toBe(0);
        expect(afterProduct.reservedOrderIds.map(String)).toEqual([first.body.orderId]);
        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(1);
        expect(afterCoupon.reservedOrderIds.map(String)).toEqual([first.body.orderId]);
    });

    test('si la sesión guardada ya caducó, reintentar libera la anterior y crea otra sin duplicar', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 1 });

        const first = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);
        await Order.updateOne(
            { _id: first.body.orderId },
            { $set: { stripeCheckoutExpiresAt: new Date(Date.now() - 1000) } }
        );

        const second = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);
        expect(second.body.orderId).not.toBe(first.body.orderId);
        expect(stripeService.expireCheckoutSession).toHaveBeenCalledWith(first.body.sessionId);
        expect(stripeService.createCheckoutSession).toHaveBeenCalledTimes(2);

        const oldOrder = await getInternalOrder(first.body.orderId);
        expect(oldOrder.paymentStatus).toBe('rechazado');
        expect(oldOrder.reservationStatus).toBe('released');
        const newOrder = await getInternalOrder(second.body.orderId);
        expect(newOrder.paymentStatus).toBe('pendiente');
        expect(newOrder.reservationStatus).toBe('active');

        const afterProduct = await getRawProduct(product._id);
        expect(afterProduct.quantity).toBe(0);
        expect(afterProduct.reservedOrderIds.map(String)).toEqual([second.body.orderId]);
        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(1);
        expect(afterCoupon.reservedOrderIds.map(String)).toEqual([second.body.orderId]);
    });

    test('si cambia el carrito se libera la reserva anterior', async () => {
        const productA = await createProduct({ name: 'Producto A', price: 100, quantity: 1 });
        const productB = await createProduct({ name: 'Producto B', price: 50, quantity: 2 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 1 });

        const first = await createCheckout(productA, { couponCode: 'DIEZ' }).expect(200);
        expect((await getRawProduct(productA._id)).quantity).toBe(0);
        expect((await getRawCoupon(coupon._id)).usedCount).toBe(1);

        const second = await createCheckout(productB, { couponCode: 'DIEZ' }).expect(200);
        expect(second.body.orderId).not.toBe(first.body.orderId);
        expect(stripeService.expireCheckoutSession).toHaveBeenCalledWith('cs_test_1');

        const oldOrder = await getInternalOrder(first.body.orderId);
        expect(oldOrder.paymentStatus).toBe('rechazado');
        expect(oldOrder.reservationStatus).toBe('released');
        const oldProduct = await getRawProduct(productA._id);
        expect(oldProduct.quantity).toBe(1);
        expect(oldProduct.reservedOrderIds).toHaveLength(0);

        const newProduct = await getRawProduct(productB._id);
        expect(newProduct.quantity).toBe(1);
        expect(newProduct.reservedOrderIds.map(String)).toEqual([second.body.orderId]);
        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(1);
        expect(afterCoupon.reservedOrderIds.map(String)).toEqual([second.body.orderId]);

        // Cambiar solo la cantidad del mismo producto también libera y vuelve a apartar.
        const productC = await createProduct({ name: 'Producto C', price: 100, quantity: 3 });
        const c1 = await createCheckout(productC, { token: otherToken, items: [{ product: productC._id.toString(), quantity: 1 }] }).expect(200);
        expect((await getRawProduct(productC._id)).quantity).toBe(2);
        const c2 = await createCheckout(productC, { token: otherToken, items: [{ product: productC._id.toString(), quantity: 2 }] }).expect(200);
        expect(c2.body.orderId).not.toBe(c1.body.orderId);
        expect((await getRawProduct(productC._id)).quantity).toBe(1);
        expect((await getInternalOrder(c1.body.orderId)).reservationStatus).toBe('released');
        expect((await getRawProduct(productC._id)).reservedOrderIds.map(String)).toEqual([c2.body.orderId]);
        expect(await Order.countDocuments({ paymentStatus: 'pendiente' })).toBeGreaterThan(0);
    });

    test('si falla la creación de la sesión de Stripe se libera todo y no queda pedido huérfano', async () => {
        const product = await createProduct({ price: 100, quantity: 3 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 2 });
        stripeService.createCheckoutSession.mockRejectedValueOnce(
            new Error('clave secreta interna sk_test_no_mostrar')
        );
        const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});

        const response = await createCheckout(product, { couponCode: 'DIEZ' }).expect(502);
        expect(response.body.msg).toBeTruthy();
        expect(JSON.stringify(response.body)).not.toMatch(/sk_test_no_mostrar|stack|Mongo|Error:/i);
        expect(consoleSpy.mock.calls.flat().join(' ')).not.toContain('sk_test_no_mostrar');

        expect(await Order.countDocuments()).toBe(0);
        const afterProduct = await getRawProduct(product._id);
        expect(afterProduct.quantity).toBe(3);
        expect(afterProduct.reservedOrderIds).toHaveLength(0);
        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(0);
        expect(afterCoupon.reservedOrderIds).toHaveLength(0);
    });

    test('un pedido pendiente creado antes de las reservas no se toca en la limpieza y se paga igual', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const oldOrder = await Order.create({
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
            pricingVersion: 2,
            stripeCheckoutSessionId: 'cs_antigua'
        });

        const cleanup = await releaseExpiredReservations();
        expect(cleanup).toEqual([]);
        expect((await getRawProduct(product._id)).quantity).toBe(5);
        expect((await Order.findById(oldOrder._id)).paymentStatus).toBe('pendiente');

        await sendWebhook(app, buildEvent({
            id: 'cs_antigua',
            amount_total: 10000,
            metadata: { orderId: oldOrder._id.toString() }
        })).expect(200);

        const paid = await getInternalOrder(oldOrder._id);
        expect(paid.paymentStatus).toBe('pagado');
        expect(paid.invoiceNumber).toBeTruthy();
        expect(paid.fulfilledAt).toBeInstanceOf(Date);
        expect((await getRawProduct(product._id)).quantity).toBe(4);
    });

    test('producto o cupón borrados con reservas vivas: liberar y confirmar no rompen ni dejan negativos', async () => {
        const product = await createProduct({ quantity: 2 });
        const coupon = await createCoupon({ code: 'BORRADO', usageLimit: 2 });
        const created = await createCheckout(product, { couponCode: 'BORRADO' }).expect(200);
        const orderId = created.body.orderId;

        await Product.deleteOne({ _id: product._id });
        await Coupon.deleteOne({ _id: coupon._id });

        await sendWebhook(app, buildEvent(
            { id: 'cs_test_1', metadata: { orderId }, payment_status: 'unpaid', status: 'expired' },
            'checkout.session.expired'
        )).expect(200);

        const cancelled = await getInternalOrder(orderId);
        expect(cancelled.paymentStatus).toBe('rechazado');
        expect(cancelled.reservationStatus).toBe('released');

        // Confirmar un pago con el producto y el cupón ya borrados.
        const product2 = await createProduct({ name: 'Producto borrado al pagar', quantity: 2 });
        const coupon2 = await createCoupon({ code: 'BORRADO2', usageLimit: 2 });
        const created2 = await createCheckout(product2, {
            token: otherToken,
            couponCode: 'BORRADO2'
        }).expect(200);
        await Product.deleteOne({ _id: product2._id });
        await Coupon.deleteOne({ _id: coupon2._id });

        await sendWebhook(app, buildEvent({
            id: created2.body.sessionId,
            metadata: { orderId: created2.body.orderId },
            amount_total: 9000
        })).expect(200);

        const paid = await getInternalOrder(created2.body.orderId);
        expect(paid.paymentStatus).toBe('pagado');
        expect(paid.stockShortage).toBe(true);
        expect(paid.items[0].stockStatus).toBe('insufficient');
        expect(paid.invoiceNumber).toBeTruthy();
        expect(paid.fulfilledAt).toBeInstanceOf(Date);
    });

    test('existencias editadas desde el panel con reservas vivas no dejan valores negativos', async () => {
        const product = await createProduct({ quantity: 2 });
        const created = await createCheckout(product, { quantity: 1 }).expect(200);
        const orderId = created.body.orderId;
        expect((await getRawProduct(product._id)).quantity).toBe(1);

        // El panel pone las existencias a 0 mientras hay una unidad apartada.
        await Product.updateOne({ _id: product._id }, { $set: { quantity: 0 } });
        await sendWebhook(app, buildEvent(
            { id: created.body.sessionId, metadata: { orderId }, payment_status: 'unpaid', status: 'expired' },
            'checkout.session.expired'
        )).expect(200);
        expect((await Product.findById(product._id)).quantity).toBe(1);

        const product2 = await createProduct({ name: 'Editado y pagado', quantity: 2 });
        const created2 = await createCheckout(product2, {
            token: otherToken,
            quantity: 2
        }).expect(200);
        expect((await Product.findById(product2._id)).quantity).toBe(0);

        await Product.updateOne({ _id: product2._id }, { $set: { quantity: 1 } });
        await sendWebhook(app, buildEvent({
            id: created2.body.sessionId,
            metadata: { orderId: created2.body.orderId },
            amount_total: 20000
        })).expect(200);

        const paid = await getInternalOrder(created2.body.orderId);
        expect(paid.paymentStatus).toBe('pagado');
        expect(paid.fulfilledAt).toBeInstanceOf(Date);
        expect((await Product.findById(product2._id)).quantity).toBe(1);
    });

    test('la web antigua no vende ni usa el cupón reservado por otro', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const created = await createCheckout(product, { token }).expect(200);

        const quote = await request(app)
            .post('/api/order/quote')
            .send({ items: [{ product: product._id.toString(), quantity: 1 }] })
            .expect(400);
        expect(quote.body.code).toBe('INSUFFICIENT_STOCK');

        const legacyOrder = await request(app)
            .post('/api/order')
            .set('x-auth-token', otherToken)
            .send({
                items: [{ product: product._id.toString(), quantity: 1 }],
                shippingAddress,
                paymentMethod: 'transferencia',
                expectedTotal: 100
            });
        expect(legacyOrder.status).toBe(400);
        expect(legacyOrder.body.code).toBe('INSUFFICIENT_STOCK');
        expect(JSON.stringify(legacyOrder.body)).not.toMatch(/stack|Mongo|ObjectId|reservedOrderIds/i);

        const paymentIntent = await request(app)
            .post('/api/stripe/create-payment-intent')
            .set('x-auth-token', otherToken)
            .send({
                items: [{ product: product._id.toString(), quantity: 1 }],
                paymentMethodType: 'card',
                expectedTotal: 100
            });
        expect(paymentIntent.status).toBe(400);
        expect(paymentIntent.body.code).toBe('INSUFFICIENT_STOCK');

        expect(await Order.countDocuments()).toBe(1);
        expect((await getRawProduct(product._id)).quantity).toBe(0);

        const product2 = await createProduct({ name: 'Cupón reservado', price: 100, quantity: 5 });
        const coupon = await createCoupon({ code: 'RESERVADO', usageLimit: 1 });
        const withCoupon = await createCheckout(product2, { token, couponCode: 'RESERVADO' }).expect(200);
        expect(created.body.orderId).toBeTruthy();

        const couponQuote = await request(app)
            .post('/api/order/quote')
            .send({
                items: [{ product: product2._id.toString(), quantity: 1 }],
                couponCode: 'RESERVADO'
            })
            .expect(200);
        expect(couponQuote.body.coupon).toMatchObject({ applied: false, reason: 'exhausted' });

        const legacyWithCoupon = await request(app)
            .post('/api/order')
            .set('x-auth-token', otherToken)
            .send({
                items: [{ product: product2._id.toString(), quantity: 1 }],
                shippingAddress,
                paymentMethod: 'transferencia',
                couponCode: 'RESERVADO',
                expectedTotal: 90
            });
        expect(legacyWithCoupon.status).toBe(409);
        expect(legacyWithCoupon.body.code).toBe('TOTAL_CHANGED');

        // El flujo antiguo sigue funcionando cuando no hay nada reservado.
        const product3 = await createProduct({ name: 'Web antigua normal', price: 100, quantity: 5 });
        const normal = await request(app)
            .post('/api/order')
            .set('x-auth-token', otherToken)
            .send({
                items: [{ product: product3._id.toString(), quantity: 1 }],
                shippingAddress,
                paymentMethod: 'transferencia',
                expectedTotal: 100
            })
            .expect(201);
        expect(normal.body.totalPrice).toBe(100);
        expect((await Product.findById(product3._id)).quantity).toBe(4);
        expect(withCoupon.body.orderId).toBeTruthy();
        expect((await Coupon.findById(coupon._id)).usedCount).toBe(1);
        expect(await Order.countDocuments()).toBe(3);
    });

    test('la limpieza arranca al reiniciar el servidor y encuentra las reservas vencidas', async () => {
        const product = await createProduct({ quantity: 1 });
        const created = await createCheckout(product).expect(200);
        const orderId = created.body.orderId;
        await Order.updateOne(
            { _id: orderId },
            { $set: { reservedUntil: new Date(Date.now() - 60 * 1000) } }
        );

        startReservationCleanup({ intervalMs: 20 });
        const released = await waitUntil(async () => (
            (await getInternalOrder(orderId)).reservationStatus === 'released'
        ));
        stopReservationCleanup();

        expect(released).toBe(true);
        expect((await getRawProduct(product._id)).quantity).toBe(1);
        const order = await getInternalOrder(orderId);
        expect(order.paymentStatus).toBe('rechazado');
    });
});
