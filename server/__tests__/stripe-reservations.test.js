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
            expect(text).not.toContain('reservationPreparedAt');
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

        // El índice único parcial de reserva activa no choca con pedidos antiguos sin reservationStatus.
        const newProduct = await createProduct({ name: 'Producto nuevo con pedido antiguo', quantity: 2 });
        const newCheckout = await createCheckout(newProduct, { token }).expect(200);

        const cleanup = await releaseExpiredReservations();
        expect(cleanup).toEqual([]);
        expect((await getRawProduct(product._id)).quantity).toBe(5);
        expect((await Order.findById(oldOrder._id)).paymentStatus).toBe('pendiente');
        expect(await Order.countDocuments()).toBe(2);
        expect(newCheckout.body.orderId).toBeTruthy();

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
        expect((await getRawProduct(newProduct._id)).quantity).toBe(1);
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

    test('el dueño del apartado puede pedir su desglose y reutilizar su pedido; otro o anónimo no', async () => {
        const product = await createProduct({ name: 'Última con cupón', price: 100, quantity: 1 });
        const coupon = await createCoupon({ code: 'UNICO', discount: 10, usageLimit: 1 });
        const first = await createCheckout(product, { couponCode: 'UNICO', expectedTotal: 90 }).expect(200);

        expect((await getRawProduct(product._id)).quantity).toBe(0);
        expect((await getRawCoupon(coupon._id)).usedCount).toBe(1);

        const quotePayload = {
            items: [{ product: product._id.toString(), quantity: 1 }],
            couponCode: 'UNICO',
            // El cuerpo nunca decide de quién es la reserva.
            userId: user._id.toString(),
            user: user._id.toString()
        };

        const ownQuote = await request(app)
            .post('/api/order/quote')
            .set('x-auth-token', token)
            .send(quotePayload)
            .expect(200);
        expect(ownQuote.body.totalPrice).toBe(90);
        expect(ownQuote.body.coupon).toMatchObject({ applied: true });
        expect(ownQuote.body.lines[0].stock).toBe(1);

        const again = await createCheckout(product, { couponCode: 'UNICO', expectedTotal: 90 }).expect(200);
        expect(again.body.orderId).toBe(first.body.orderId);
        expect(again.body.sessionId).toBe(first.body.sessionId);
        expect(await Order.countDocuments()).toBe(1);
        expect((await getInternalOrder(first.body.orderId)).reservationStatus).toBe('active');
        expect((await getRawProduct(product._id)).quantity).toBe(0);
        expect((await getRawCoupon(coupon._id)).usedCount).toBe(1);
        expect(stripeService.createCheckoutSession).toHaveBeenCalledTimes(1);

        const otherQuote = await request(app)
            .post('/api/order/quote')
            .set('x-auth-token', otherToken)
            .send(quotePayload)
            .expect(400);
        expect(otherQuote.body.code).toBe('INSUFFICIENT_STOCK');

        const anonymousQuote = await request(app)
            .post('/api/order/quote')
            .send(quotePayload)
            .expect(400);
        expect(anonymousQuote.body.code).toBe('INSUFFICIENT_STOCK');

        const invalidTokenQuote = await request(app)
            .post('/api/order/quote')
            .set('x-auth-token', 'token-invalido')
            .send(quotePayload)
            .expect(400);
        expect(invalidTokenQuote.body.code).toBe('INSUFFICIENT_STOCK');

        // Con existencias de sobra, el cupón de un solo uso solo vale para quien lo apartó.
        const product2 = await createProduct({ name: 'Cupón de un uso', price: 100, quantity: 5 });
        const coupon2 = await createCoupon({ code: 'UNOUSO', discount: 20, usageLimit: 1 });
        const couponOrder = await createCheckout(product2, {
            token: otherToken,
            couponCode: 'UNOUSO',
            expectedTotal: 80
        }).expect(200);

        const ownerCouponQuote = await request(app)
            .post('/api/order/quote')
            .set('x-auth-token', otherToken)
            .send({
                items: [{ product: product2._id.toString(), quantity: 1 }],
                couponCode: 'UNOUSO'
            })
            .expect(200);
        expect(ownerCouponQuote.body.totalPrice).toBe(80);
        expect(ownerCouponQuote.body.coupon).toMatchObject({ applied: true });

        const otherCouponQuote = await request(app)
            .post('/api/order/quote')
            .set('x-auth-token', token)
            .send({
                items: [{ product: product2._id.toString(), quantity: 1 }],
                couponCode: 'UNOUSO'
            })
            .expect(200);
        expect(otherCouponQuote.body.totalPrice).toBe(100);
        expect(otherCouponQuote.body.coupon).toMatchObject({ applied: false, reason: 'exhausted' });

        const anonymousCouponQuote = await request(app)
            .post('/api/order/quote')
            .send({
                items: [{ product: product2._id.toString(), quantity: 1 }],
                couponCode: 'UNOUSO'
            })
            .expect(200);
        expect(anonymousCouponQuote.body.totalPrice).toBe(100);
        expect(anonymousCouponQuote.body.coupon).toMatchObject({ applied: false, reason: 'exhausted' });

        const againCoupon = await createCheckout(product2, {
            token: otherToken,
            couponCode: 'UNOUSO',
            expectedTotal: 80
        }).expect(200);
        expect(againCoupon.body.orderId).toBe(couponOrder.body.orderId);
    });

    test('las rutas antiguas ya no existen y lo reservado sigue protegido', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const created = await createCheckout(product, { token }).expect(200);
        expect(created.body.orderId).toBeTruthy();

        const quote = await request(app)
            .post('/api/order/quote')
            .send({ items: [{ product: product._id.toString(), quantity: 1 }] })
            .expect(400);
        expect(quote.body.code).toBe('INSUFFICIENT_STOCK');

        const removedPayloads = [
            ['/api/order', {
                items: [{ product: product._id.toString(), quantity: 1 }],
                shippingAddress,
                paymentMethod: 'transferencia',
                expectedTotal: 100
            }],
            ['/api/order/create-payment-intent', {
                items: [{ product: product._id.toString(), quantity: 1 }],
                expectedTotal: 100
            }],
            ['/api/stripe/create-payment-intent', {
                items: [{ product: product._id.toString(), quantity: 1 }],
                paymentMethodType: 'card',
                expectedTotal: 100
            }]
        ];
        for (const [route, payload] of removedPayloads) {
            const response = await request(app)
                .post(route)
                .set('x-auth-token', otherToken)
                .send(payload);
            expect(response.status).toBe(404);
        }

        const product2 = await createProduct({ name: 'Cupón reservado', price: 100, quantity: 5 });
        const coupon = await createCoupon({ code: 'RESERVADO', usageLimit: 1 });
        const withCoupon = await createCheckout(product2, { token: otherToken, couponCode: 'RESERVADO' }).expect(200);

        const couponQuote = await request(app)
            .post('/api/order/quote')
            .send({
                items: [{ product: product2._id.toString(), quantity: 1 }],
                couponCode: 'RESERVADO'
            })
            .expect(200);
        expect(couponQuote.body.coupon).toMatchObject({ applied: false, reason: 'exhausted' });

        const couponApply = await request(app)
            .post('/api/coupon/apply/RESERVADO')
            .set('x-auth-token', otherToken)
            .send({});
        expect(couponApply.status).toBe(404);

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
        expect(legacyWithCoupon.status).toBe(404);

        expect(await Order.countDocuments()).toBe(2);
        expect((await getRawProduct(product._id)).quantity).toBe(0);
        expect((await getRawProduct(product._id)).reservedOrderIds.map(String)).toEqual([created.body.orderId]);

        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(1);
        expect(afterCoupon.reservedOrderIds.map(String)).toEqual([withCoupon.body.orderId]);
        expect(afterCoupon.countedOrderIds).toEqual([]);
    });

    test('doble clic simultáneo del mismo usuario: una reserva, una sesión idempotente y sin campos internos', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 1 });

        const sessionsByKey = new Map();
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        stripeService.createCheckoutSession.mockImplementation((params, options) => {
            const key = options && options.idempotencyKey;
            expect(key).toBeTruthy();
            if (!sessionsByKey.has(key)) {
                sessionsByKey.set(key, (async () => {
                    await gate;
                    return {
                        id: 'cs_idempotente',
                        client_secret: 'cs_idempotente_secret',
                        expires_at: params.expires_at
                    };
                })());
            }
            return sessionsByKey.get(key);
        });

        const first = Promise.resolve(createCheckout(product, { couponCode: 'DIEZ' }));
        const second = Promise.resolve(createCheckout(product, { couponCode: 'DIEZ' }));

        const started = await waitUntil(() => stripeService.createCheckoutSession.mock.calls.length >= 1);
        expect(started).toBe(true);
        release();
        const [r1, r2] = await Promise.all([first, second]);

        expect([r1.status, r2.status]).toEqual([200, 200]);
        expect(r1.body.orderId).toBe(r2.body.orderId);
        expect(r1.body.sessionId).toBe('cs_idempotente');
        expect(r2.body.sessionId).toBe('cs_idempotente');
        expect(r1.body.clientSecret).toBe(r2.body.clientSecret);
        expect(await Order.countDocuments()).toBe(1);

        const calls = stripeService.createCheckoutSession.mock.calls;
        expect(calls.length).toBeGreaterThanOrEqual(1);
        const firstKey = calls[0][1].idempotencyKey;
        const firstParams = calls[0][0];
        for (const [params, options] of calls) {
            expect(options.idempotencyKey).toBe(firstKey);
            expect(params).toEqual(firstParams);
            expect(params.expires_at).toBe(Math.floor(
                (await getInternalOrder(r1.body.orderId)).stripeCheckoutExpiresAt.getTime() / 1000
            ));
        }
        expect(firstKey).toContain(r1.body.orderId);

        const afterProduct = await getRawProduct(product._id);
        expect(afterProduct.quantity).toBe(0);
        expect(afterProduct.reservedOrderIds.map(String)).toEqual([r1.body.orderId]);
        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(1);
        expect(afterCoupon.reservedOrderIds.map(String)).toEqual([r1.body.orderId]);
    });

    test('la sesión se repite con los mismos parámetros y clave de idempotencia si faltó guardarla', async () => {
        const product = await createProduct({ price: 100, quantity: 2 });
        const sessionsByKey = new Map();
        stripeService.createCheckoutSession.mockImplementation(async (params, options) => {
            const key = options && options.idempotencyKey;
            if (!sessionsByKey.has(key)) {
                sessionsByKey.set(key, {
                    id: `cs_${sessionsByKey.size + 1}`,
                    client_secret: `secret_${sessionsByKey.size + 1}`,
                    expires_at: params.expires_at
                });
            }
            return sessionsByKey.get(key);
        });

        const first = await createCheckout(product).expect(200);
        const firstParams = stripeService.createCheckoutSession.mock.calls[0][0];
        const firstOptions = stripeService.createCheckoutSession.mock.calls[0][1];
        expect(firstOptions.idempotencyKey).toBe(`checkout-session-${first.body.orderId}`);

        // Simula que Stripe creó la sesión pero el proceso murió antes de guardar su id.
        await Order.updateOne(
            { _id: first.body.orderId },
            { $unset: { stripeCheckoutSessionId: 1, stripeCheckoutClientSecret: 1 } }
        );

        const retry = await createCheckout(product).expect(200);
        expect(retry.body.orderId).toBe(first.body.orderId);
        expect(retry.body.sessionId).toBe(first.body.sessionId);
        expect(retry.body.clientSecret).toBe(first.body.clientSecret);
        expect(stripeService.createCheckoutSession).toHaveBeenCalledTimes(2);

        const retryParams = stripeService.createCheckoutSession.mock.calls[1][0];
        const retryOptions = stripeService.createCheckoutSession.mock.calls[1][1];
        expect(retryOptions.idempotencyKey).toBe(firstOptions.idempotencyKey);
        expect(retryParams).toEqual(firstParams);
        expect(retryParams.expires_at).toBe(firstParams.expires_at);

        const afterProduct = await getRawProduct(product._id);
        expect(afterProduct.quantity).toBe(1);
        expect(afterProduct.reservedOrderIds.map(String)).toEqual([first.body.orderId]);
    });

    test('si la petición duplicada falla no borra ni libera el pedido de la que va bien', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 1 });

        let call = 0;
        let release;
        let firstStartedResolve;
        const firstStarted = new Promise((resolve) => { firstStartedResolve = resolve; });
        const gate = new Promise((resolve) => { release = resolve; });
        jest.spyOn(console, 'error').mockImplementation(() => {});
        stripeService.createCheckoutSession.mockImplementation(async (params) => {
            call += 1;
            if (call === 1) {
                firstStartedResolve();
                await gate;
                return {
                    id: 'cs_buena',
                    client_secret: 'cs_buena_secret',
                    expires_at: params.expires_at
                };
            }
            throw new Error('fallo de la petición duplicada');
        });

        const first = Promise.resolve(createCheckout(product, { couponCode: 'DIEZ' }));
        const second = Promise.resolve(createCheckout(product, { couponCode: 'DIEZ' }));

        await firstStarted;
        await waitUntil(() => call >= 2);
        release();
        const [r1, r2] = await Promise.all([first, second]);

        const statuses = [r1.status, r2.status].sort();
        expect(statuses).toEqual([200, 502]);
        const good = r1.status === 200 ? r1 : r2;
        const failed = r1.status === 502 ? r1 : r2;
        expect(good.body.sessionId).toBe('cs_buena');
        expect(failed.body.msg).toBeTruthy();
        expect(JSON.stringify(failed.body)).not.toMatch(/stack|Mongo|Error:|secret/i);

        expect(await Order.countDocuments()).toBe(1);
        const order = await getInternalOrder(good.body.orderId);
        expect(order.paymentStatus).toBe('pendiente');
        expect(order.reservationStatus).toBe('active');
        expect(order.stripeCheckoutSessionId).toBe('cs_buena');

        const afterProduct = await getRawProduct(product._id);
        expect(afterProduct.quantity).toBe(0);
        expect(afterProduct.reservedOrderIds.map(String)).toEqual([good.body.orderId]);
        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(1);
        expect(afterCoupon.reservedOrderIds.map(String)).toEqual([good.body.orderId]);
    });

    test('al cambiar el carrito, si la sesión anterior está pagada se finaliza y no se libera', async () => {
        const productA = await createProduct({ name: 'Producto A', price: 100, quantity: 2 });
        const productB = await createProduct({ name: 'Producto B', price: 50, quantity: 2 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 1 });

        const first = await createCheckout(productA, { couponCode: 'DIEZ' }).expect(200);
        const orderId = first.body.orderId;
        stripeService.retrieveCheckoutSession.mockResolvedValue({
            id: first.body.sessionId,
            status: 'complete',
            payment_status: 'paid',
            amount_total: 9000,
            currency: 'eur',
            payment_intent: 'pi_test_1',
            metadata: { orderId }
        });

        const second = await createCheckout(productB, { couponCode: 'DIEZ' }).expect(409);
        expect(second.body.code).toBe('PREVIOUS_ORDER_PAID');
        expect(second.body.msg).toMatch(/ya se ha completado/i);
        expect(stripeService.expireCheckoutSession).not.toHaveBeenCalled();

        const oldOrder = await getInternalOrder(orderId);
        expect(oldOrder.paymentStatus).toBe('pagado');
        expect(oldOrder.reservationStatus).toBe('confirmed');
        expect(oldOrder.invoiceNumber).toMatch(/^FAC-\d{4}-\d{6}$/);
        expect(oldOrder.fulfilledAt).toBeInstanceOf(Date);

        const afterA = await getRawProduct(productA._id);
        expect(afterA.quantity).toBe(1);
        expect(afterA.stockDiscountedOrderIds.map(String)).toContain(orderId);
        const afterCoupon = await getRawCoupon(coupon._id);
        expect(afterCoupon.usedCount).toBe(1);
        expect(afterCoupon.countedOrderIds.map(String)).toEqual([orderId]);
        expect((await getRawProduct(productB._id)).quantity).toBe(2);
        expect(await Order.countDocuments()).toBe(1);
    });

    test('al cambiar el carrito no se libera si Stripe no confirma la caducidad; se reintenta después', async () => {
        const productA = await createProduct({ name: 'Producto A', price: 100, quantity: 1 });
        const productB = await createProduct({ name: 'Producto B', price: 50, quantity: 2 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 1 });

        const first = await createCheckout(productA, { couponCode: 'DIEZ' }).expect(200);
        const orderId = first.body.orderId;

        const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
        stripeService.retrieveCheckoutSession.mockRejectedValueOnce(new Error('Stripe caído'));

        const failed = await createCheckout(productB, { couponCode: 'DIEZ' }).expect(503);
        expect(failed.body.code).toBe('CHECKOUT_STATE_UNKNOWN');
        expect(failed.body.msg).toMatch(/comprobar el estado del pago anterior/i);
        expect(JSON.stringify(failed.body)).not.toMatch(/stack|Mongo|Error:/i);

        let oldOrder = await getInternalOrder(orderId);
        expect(oldOrder.paymentStatus).toBe('pendiente');
        expect(oldOrder.reservationStatus).toBe('active');
        expect((await getRawProduct(productA._id)).quantity).toBe(0);
        expect((await getRawCoupon(coupon._id)).usedCount).toBe(1);
        expect((await getRawProduct(productB._id)).quantity).toBe(2);
        expect(await Order.countDocuments()).toBe(1);

        // Si caducar falla y Stripe sigue sin confirmar la caducidad, tampoco se libera.
        stripeService.retrieveCheckoutSession.mockResolvedValue({
            id: first.body.sessionId,
            status: 'open',
            payment_status: 'unpaid'
        });
        stripeService.expireCheckoutSession.mockRejectedValueOnce(new Error('timeout'));
        const failedExpire = await createCheckout(productB, { couponCode: 'DIEZ' }).expect(503);
        expect(failedExpire.body.code).toBe('CHECKOUT_STATE_UNKNOWN');
        expect((await getRawProduct(productA._id)).quantity).toBe(0);
        oldOrder = await getInternalOrder(orderId);
        expect(oldOrder.reservationStatus).toBe('active');

        // Cuando Stripe confirma la caducidad, se libera y se crea el pedido nuevo.
        stripeService.expireCheckoutSession.mockResolvedValueOnce({
            id: first.body.sessionId,
            status: 'expired',
            payment_status: 'unpaid'
        });
        const changed = await createCheckout(productB, { couponCode: 'DIEZ' }).expect(200);
        expect(changed.body.orderId).not.toBe(orderId);
        expect(stripeService.expireCheckoutSession).toHaveBeenCalledWith(first.body.sessionId);
        oldOrder = await getInternalOrder(orderId);
        expect(oldOrder.paymentStatus).toBe('rechazado');
        expect(oldOrder.reservationStatus).toBe('released');
        expect((await getRawProduct(productA._id)).quantity).toBe(1);
        expect((await getRawProduct(productB._id)).quantity).toBe(1);
        expect((await getRawCoupon(coupon._id)).usedCount).toBe(1);
        expect((await getRawCoupon(coupon._id)).reservedOrderIds.map(String)).toEqual([changed.body.orderId]);
        expect(await Order.countDocuments()).toBe(2);
        expect(errorSpy).toHaveBeenCalled();
        expect(warnSpy).toHaveBeenCalled();
    });

    test('la limpieza libera reservas de pedidos que el administrador pasó a rechazado y pregunta antes a Stripe', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const coupon = await createCoupon({ code: 'DIEZ', usageLimit: 1 });
        const created = await createCheckout(product, { couponCode: 'DIEZ' }).expect(200);
        const orderId = created.body.orderId;

        // El administrador cambia el estado de pago a mano mientras la reserva sigue viva.
        await request(app)
            .put(`/api/order/${orderId}/payment`)
            .set('x-auth-token', adminToken)
            .send({ paymentStatus: 'rechazado' })
            .expect(200);
        expect((await getInternalOrder(orderId)).paymentStatus).toBe('rechazado');
        expect((await getRawProduct(product._id)).quantity).toBe(0);

        const results = await releaseExpiredReservations();
        expect(results).toEqual([{ orderId, outcome: 'released_expired_session' }]);
        expect(stripeService.retrieveCheckoutSession).toHaveBeenCalledWith(created.body.sessionId);
        expect(stripeService.expireCheckoutSession).toHaveBeenCalledWith(created.body.sessionId);

        const order = await getInternalOrder(orderId);
        expect(order.paymentStatus).toBe('rechazado');
        expect(order.reservationStatus).toBe('released');
        expect((await getRawProduct(product._id)).quantity).toBe(1);
        expect((await getRawCoupon(coupon._id)).usedCount).toBe(0);
        expect((await getRawCoupon(coupon._id)).reservedOrderIds || []).toHaveLength(0);

        // Si Stripe dice que sí se pagó, se finaliza en vez de liberar.
        const product2 = await createProduct({ name: 'Pagado a mano rechazado', price: 100, quantity: 1 });
        const created2 = await createCheckout(product2, { token: otherToken }).expect(200);
        const orderId2 = created2.body.orderId;
        await request(app)
            .put(`/api/order/${orderId2}/payment`)
            .set('x-auth-token', adminToken)
            .send({ paymentStatus: 'rechazado' })
            .expect(200);
        stripeService.retrieveCheckoutSession.mockResolvedValueOnce({
            id: created2.body.sessionId,
            status: 'complete',
            payment_status: 'paid',
            amount_total: 10000,
            currency: 'eur',
            payment_intent: 'pi_test_1',
            metadata: { orderId: orderId2 }
        });

        const secondResults = await releaseExpiredReservations();
        expect(secondResults).toEqual([{ orderId: orderId2, outcome: 'paid' }]);
        const paid = await getInternalOrder(orderId2);
        expect(paid.paymentStatus).toBe('pagado');
        expect(paid.reservationStatus).toBe('confirmed');
        expect(paid.invoiceNumber).toBeTruthy();
        expect(paid.fulfilledAt).toBeInstanceOf(Date);
        expect((await getRawProduct(product2._id)).quantity).toBe(0);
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
