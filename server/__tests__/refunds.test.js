const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const webhookRoutes = require('../routes/stripeWebhook.route');
const stripeRoutes = require('../routes/stripe.route');
const orderRoutes = require('../routes/order.route');
const returnRoutes = require('../routes/return.route');
const adminRoutes = require('../routes/admin.route');
const stripeService = require('../services/stripeService');
const emailService = require('../services/emailService');
const {
    releaseOrderReservation,
    markOrderReservationReleased
} = require('../services/reservationService');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Category = require('../models/Category');
const Coupon = require('../models/Coupon');
const Return = require('../models/Return');
const Refund = require('../models/Refund');
const Notification = require('../models/Notification');
const Counter = require('../models/Counter');
const User = require('../models/User');

const WEBHOOK_SECRET = 'whsec_inventado_reembolsos';
const TEST_KEY = 'sk_test_inventada_reembolsos';

const createApp = () => {
    const app = express();
    app.use('/api/stripe/webhook', webhookRoutes);
    app.use(express.json());
    app.use('/api/stripe', stripeRoutes);
    app.use('/api/order', orderRoutes);
    app.use('/api/admin', adminRoutes);
    app.use('/api/returns', returnRoutes);
    return app;
};

const shippingAddress = {
    fullName: 'Cliente Reembolsos',
    address: 'Calle Reembolso 1',
    city: 'Ciudad Prueba',
    postalCode: '28001',
    country: 'España',
    phone: '600000003',
    email: 'reembolsos@pruebas.test'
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

const checkoutEvent = (order, sessionId, overrides = {}) => ({
    id: `evt_checkout_${Date.now()}_${Math.random()}`,
    type: 'checkout.session.completed',
    data: {
        object: {
            id: sessionId,
            object: 'checkout.session',
            payment_status: 'paid',
            status: 'complete',
            amount_total: Math.round(Number(order.totalPrice) * 100),
            currency: 'eur',
            payment_intent: order.stripePaymentIntentId || 'pi_late_1',
            metadata: { orderId: order._id.toString() },
            ...overrides
        }
    }
});

const refundEvent = (refund, type = 'refund.updated') => ({
    id: `evt_refund_${Date.now()}_${Math.random()}`,
    type,
    data: {
        object: {
            object: 'refund',
            currency: 'eur',
            ...refund
        }
    }
});

describe('Cancelaciones y devoluciones con existencias y reembolsos (#41)', () => {
    let app;
    let category;
    let user;
    let otherUser;
    let admin;
    let token;
    let otherToken;
    let adminToken;
    let refundCounter;

    const createProduct = (overrides = {}) => Product.create({
        name: overrides.name || `Producto reembolsos ${Math.random()}`,
        description: 'Descripción de pruebas',
        price: overrides.price ?? 100,
        category: category._id,
        quantity: overrides.quantity ?? 5,
        ...overrides
    });

    const createOrder = async (overrides = {}) => {
        const items = overrides.items || [{
            product: new mongoose.Types.ObjectId(),
            name: 'Producto',
            quantity: 1,
            price: 100,
            stockStatus: 'done'
        }];
        const itemsPrice = overrides.itemsPrice
            ?? items.reduce((sum, item) => sum + Number(item.price) * Number(item.quantity), 0);
        const shippingPrice = overrides.shippingPrice ?? 0;
        const discountAmount = overrides.discountAmount ?? 0;
        const totalPrice = overrides.totalPrice ?? Math.max(0, itemsPrice - discountAmount + shippingPrice);
        const order = await Order.create({
            user: overrides.user ? overrides.user : user._id,
            items,
            shippingAddress,
            paymentMethod: 'tarjeta',
            paymentFlow: overrides.paymentFlow ?? 'stripe_checkout',
            paymentStatus: overrides.paymentStatus ?? 'pagado',
            stripePaymentIntentId: overrides.paymentFlow === 'legacy'
                ? undefined
                : (overrides.stripePaymentIntentId ?? `pi_test_${new mongoose.Types.ObjectId()}`),
            orderStatus: overrides.orderStatus ?? 'entregado',
            deliveredAt: overrides.deliveredAt ?? new Date(),
            pricingVersion: 2,
            discountAmount,
            itemsPrice,
            shippingPrice,
            taxPrice: 0,
            totalPrice,
            ...overrides
        });
        return order;
    };

    const createReturn = async (order, overrides = {}) => {
        const items = overrides.items || order.items.map((item) => ({
            product: item.product,
            name: item.name,
            quantity: item.quantity,
            price: item.price,
            reason: 'no_lo_quiero'
        }));
        return Return.create({
            user: order.user,
            order: order._id,
            items,
            reason: 'no_lo_quiero',
            status: overrides.status ?? 'recibida',
            refundAmount: overrides.refundAmount ?? Number(order.totalPrice),
            restock: overrides.restock ?? false,
            ...overrides
        });
    };

    const cancelOrder = (orderId, authToken = adminToken) => (
        request(app)
            .put(`/api/order/${orderId}/status`)
            .set('x-auth-token', authToken)
            .send({ orderStatus: 'cancelado' })
    );

    const markReturn = (returnId, body, authToken = adminToken) => (
        request(app)
            .put(`/api/returns/admin/${returnId}/status`)
            .set('x-auth-token', authToken)
            .send(body)
    );

    const postReturn = (payload, authToken = token) => (
        request(app)
            .post('/api/returns')
            .set('x-auth-token', authToken)
            .send(payload)
    );

    const createCheckoutOrder = (product, options = {}) => (
        request(app)
            .post('/api/stripe/create-checkout-session')
            .set('x-auth-token', options.token || token)
            .send({
                items: [{ product: product._id.toString(), quantity: options.quantity ?? 1 }],
                shippingAddress,
                expectedTotal: options.expectedTotal,
                couponCode: options.couponCode
            })
    );

    const getRawProduct = (productId) => Product.findById(productId)
        .select('+restockedReturnIds +restockedOrderIds +reservedOrderIds +stockDiscountedOrderIds');
    const getRawOrder = (orderId) => Order.findById(orderId)
        .select('+refundClaimedAt +refundClaimToken +reservationStatus +reservedUntil');

    beforeAll(async () => {
        await mongoose.connect(process.env.MONGO_URL, { dbName: 'pruebas-reembolsos' });
        app = createApp();
        await Promise.all([
            Order.init(),
            Return.init(),
            Product.init(),
            Coupon.init(),
            Refund.init(),
            Notification.init(),
            Category.init()
        ]);

        category = await Category.create({ name: 'Categoría reembolsos' });
        user = await User.create({
            name: 'Usuario reembolsos',
            email: 'reembolsos-usuario@pruebas.test',
            password: 'inventada'
        });
        otherUser = await User.create({
            name: 'Otro usuario reembolsos',
            email: 'reembolsos-otro@pruebas.test',
            password: 'inventada'
        });
        admin = await User.create({
            name: 'Admin reembolsos',
            email: 'reembolsos-admin@pruebas.test',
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
        refundCounter = 0;

        await Promise.all([
            Order.deleteMany({}),
            Product.deleteMany({}),
            Coupon.deleteMany({}),
            Return.deleteMany({}),
            Refund.deleteMany({}),
            Notification.deleteMany({}),
            Counter.deleteMany({})
        ]);

        let sessionCounter = 0;
        jest.spyOn(stripeService, 'createCheckoutSession').mockImplementation(async () => {
            sessionCounter += 1;
            return {
                id: `cs_test_${sessionCounter}`,
                client_secret: `cs_test_${sessionCounter}_secret`,
                expires_at: Math.floor(Date.now() / 1000) + 35 * 60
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
        jest.spyOn(stripeService, 'createRefund').mockImplementation(async (params) => {
            refundCounter += 1;
            return {
                id: `re_test_${refundCounter}`,
                object: 'refund',
                amount: params.amount,
                currency: 'eur',
                status: 'succeeded'
            };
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

    test('cancelar tras una devolución no revendible no repone la unidad devuelta', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 100, stockStatus: 'done' }],
            totalPrice: 200
        });
        const returnRequest = await createReturn(order, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: false,
            restockedAt: new Date(),
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, reason: 'defectuoso' }]
        });
        await Refund.create({
            refundId: 're_no_revendible',
            order: order._id,
            return: returnRequest._id,
            amount: 100,
            status: 'succeeded',
            purpose: 'return'
        });
        await Order.updateOne({ _id: order._id }, { $set: { refundedAmount: 100 } });

        await cancelOrder(order._id).expect(200);
        expect((await Product.findById(product._id)).quantity).toBe(2);
        expect(stripeService.createRefund.mock.calls[0][0].amount).toBe(10000);
        expect((await Order.findById(order._id)).refundedAmount).toBe(200);
    });

    test('cancelar un pedido pagado reembolsa todo lo pendiente (envío incluido), repone y no se repite', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 100, stockStatus: 'done' }],
            itemsPrice: 200,
            shippingPrice: 10,
            totalPrice: 210
        });

        const response = await cancelOrder(order._id).expect(200);
        expect(response.body.orderStatus).toBe('cancelado');
        expect(response.body.paymentStatus).toBe('pagado');
        expect(stripeService.createRefund).toHaveBeenCalledTimes(1);
        const [params, options] = stripeService.createRefund.mock.calls[0];
        expect(params).toMatchObject({
            payment_intent: order.stripePaymentIntentId,
            amount: 21000,
            metadata: { orderId: order._id.toString(), purpose: 'order_cancel' }
        });
        expect(options.idempotencyKey).toBe(`order-cancel-refund-${order._id}-0`);

        expect((await Product.findById(product._id)).quantity).toBe(3);
        let stored = await Order.findById(order._id);
        expect(stored.refundedAmount).toBe(210);
        expect(stored.cancelledAt).toBeInstanceOf(Date);
        expect((await Refund.find({ order: order._id })).map((r) => r.status)).toEqual(['succeeded']);
        const rawOrder = await getRawOrder(order._id);
        expect(rawOrder.refundClaimToken).toBeUndefined();
        expect(rawOrder.refundClaimedAt).toBeUndefined();

        // Repetir no repone ni reembolsa dos veces.
        const second = await cancelOrder(order._id).expect(200);
        expect(second.body.orderStatus).toBe('cancelado');
        expect(stripeService.createRefund).toHaveBeenCalledTimes(1);
        expect((await Product.findById(product._id)).quantity).toBe(3);
        stored = await Order.findById(order._id);
        expect(stored.refundedAmount).toBe(210);
    });

    test('doble clic y dos administradores a la vez solo reembolsan y reponen una vez', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 100, stockStatus: 'done' }],
            totalPrice: 200
        });

        const [first, second] = await Promise.all([
            cancelOrder(order._id),
            cancelOrder(order._id)
        ]);

        expect([200, 409]).toContain(first.status);
        expect([200, 409]).toContain(second.status);
        expect(first.status === 200 || second.status === 200).toBe(true);
        expect(stripeService.createRefund).toHaveBeenCalledTimes(1);
        expect((await Product.findById(product._id)).quantity).toBe(3);
        const stored = await Order.findById(order._id);
        expect(stored.orderStatus).toBe('cancelado');
        expect(stored.refundedAmount).toBe(200);
        expect(await Refund.countDocuments({ order: order._id })).toBe(1);
    });

    test('si falla el reembolso al cancelar no se marca cancelado ni repone y se puede reintentar', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 100, stockStatus: 'done' }],
            totalPrice: 200
        });
        const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        stripeService.createRefund.mockRejectedValueOnce(new Error('detalle interno sk_test_no_mostrar'));

        const failed = await cancelOrder(order._id).expect(502);
        expect(JSON.stringify(failed.body)).not.toMatch(/sk_test_no_mostrar|stack|detalle interno/i);
        let stored = await Order.findById(order._id);
        expect(stored.orderStatus).toBe('entregado');
        expect(stored.refundedAmount).toBe(0);
        expect((await Product.findById(product._id)).quantity).toBe(1);
        expect(await Refund.countDocuments({ order: order._id, status: 'succeeded' })).toBe(0);
        expect(consoleSpy.mock.calls.flat().join(' ')).not.toContain('sk_test_no_mostrar');

        const retried = await cancelOrder(order._id).expect(200);
        expect(retried.body.orderStatus).toBe('cancelado');
        expect(stripeService.createRefund).toHaveBeenCalledTimes(2);
        expect((await Product.findById(product._id)).quantity).toBe(3);
        stored = await Order.findById(order._id);
        expect(stored.refundedAmount).toBe(200);
    });

    test('cancelar un pedido con una devolución parcial ya reembolsada reembolsa solo el resto y no repone dos veces', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        await Product.updateOne({ _id: product._id }, { $set: { quantity: 1 } });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 3, price: 100, stockStatus: 'done' }],
            totalPrice: 300
        });
        const previousReturn = await createReturn(order, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: true,
            restockedAt: new Date(),
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, reason: 'no_lo_quiero' }]
        });
        await Refund.create({
            refundId: 're_previo',
            order: order._id,
            return: previousReturn._id,
            amount: 100,
            status: 'succeeded',
            purpose: 'return'
        });
        await Order.updateOne({ _id: order._id }, { $set: { refundedAmount: 100 } });

        const response = await cancelOrder(order._id).expect(200);
        expect(response.body.orderStatus).toBe('cancelado');
        const [params] = stripeService.createRefund.mock.calls[0];
        expect(params.amount).toBe(20000);
        expect((await Product.findById(product._id)).quantity).toBe(3);
        const stored = await Order.findById(order._id);
        expect(stored.refundedAmount).toBe(300);
    });

    test('cancelación y devolución del mismo pedido a la vez no duplican reembolso ni reposición', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 100, stockStatus: 'done' }],
            totalPrice: 200
        });
        const returnRequest = await createReturn(order, {
            status: 'recibida',
            refundAmount: 200,
            restock: true
        });
        stripeService.createRefund.mockImplementation(async (params) => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            refundCounter += 1;
            return {
                id: `re_test_${refundCounter}`,
                amount: params.amount,
                status: 'succeeded'
            };
        });

        const [cancelResponse, returnResponse] = await Promise.all([
            cancelOrder(order._id),
            markReturn(returnRequest._id, { status: 'reembolsada', refundAmount: 200, restock: true })
        ]);

        expect([200, 409]).toContain(cancelResponse.status);
        expect([200, 409]).toContain(returnResponse.status);
        expect(cancelResponse.status === 200 || returnResponse.status === 200).toBe(true);
        const totalRefunded = stripeService.createRefund.mock.calls.reduce(
            (sum, call) => sum + call[0].amount,
            0
        );
        expect(totalRefunded).toBeLessThanOrEqual(20000);
        expect(await Refund.countDocuments({ order: order._id, status: 'succeeded' })).toBeLessThanOrEqual(1);
        const stored = await Order.findById(order._id);
        expect(stored.refundedAmount).toBeLessThanOrEqual(200);
        expect((await Product.findById(product._id)).quantity).toBe(3);
        const storedReturn = await Return.findById(returnRequest._id);
        if (storedReturn.status === 'reembolsada') {
            expect(stored.refundedAmount).toBeGreaterThanOrEqual(200);
        }
    });

    test('doble clic al reembolsar una devolución no duplica reembolso ni reposición', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const returnRequest = await createReturn(order, {
            status: 'recibida',
            refundAmount: 100,
            restock: true
        });
        stripeService.createRefund.mockImplementation(async (params) => {
            await new Promise((resolve) => setTimeout(resolve, 10));
            refundCounter += 1;
            return {
                id: `re_test_${refundCounter}`,
                amount: params.amount,
                status: 'succeeded'
            };
        });

        const [first, second] = await Promise.all([
            markReturn(returnRequest._id, { status: 'reembolsada', refundAmount: 100, restock: true }),
            markReturn(returnRequest._id, { status: 'reembolsada', refundAmount: 100, restock: true })
        ]);
        expect([200, 409]).toContain(first.status);
        expect([200, 409]).toContain(second.status);
        expect(first.status === 200 || second.status === 200).toBe(true);
        expect(stripeService.createRefund).toHaveBeenCalledTimes(1);
        expect((await Product.findById(product._id)).quantity).toBe(1);
        expect((await Order.findById(order._id)).refundedAmount).toBe(100);
        expect((await Return.findById(returnRequest._id)).status).toBe('reembolsada');
    });

    test('un reclamo viejo de una devolución no deja el reintento atascado', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const returnRequest = await createReturn(order, {
            status: 'recibida',
            refundAmount: 100,
            restock: true
        });
        await Return.updateOne(
            { _id: returnRequest._id },
            {
                $set: {
                    refundClaimedAt: new Date(Date.now() - 2 * 60 * 1000),
                    refundClaimToken: 'reclamo-viejo'
                }
            }
        );

        const response = await markReturn(returnRequest._id, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: true
        }).expect(200);
        expect(response.body.return.status).toBe('reembolsada');
        expect(stripeService.createRefund).toHaveBeenCalledTimes(1);
        expect((await Product.findById(product._id)).quantity).toBe(1);
    });

    test('cancelación con reembolso pendiente se completa en el webhook y un fallo deja reintentar', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 100, stockStatus: 'done' }],
            totalPrice: 200
        });
        stripeService.createRefund.mockResolvedValueOnce({
            id: 're_cancel_pendiente',
            amount: 20000,
            status: 'pending'
        });
        const pending = await cancelOrder(order._id).expect(200);
        expect(pending.body.refundPending).toBe(true);
        expect((await Order.findById(order._id)).orderStatus).toBe('entregado');
        expect((await Product.findById(product._id)).quantity).toBe(1);

        // Reintentar mientras está pendiente no vuelve a llamar a Stripe.
        const again = await cancelOrder(order._id).expect(200);
        expect(again.body.refundPending).toBe(true);
        expect(stripeService.createRefund).toHaveBeenCalledTimes(1);

        await sendWebhook(app, refundEvent({
            id: 're_cancel_pendiente',
            payment_intent: order.stripePaymentIntentId,
            amount: 20000,
            status: 'succeeded',
            metadata: { orderId: order._id.toString(), purpose: 'order_cancel' }
        }, 'refund.updated')).expect(200);

        expect((await Order.findById(order._id)).orderStatus).toBe('cancelado');
        expect((await Order.findById(order._id)).refundedAmount).toBe(200);
        expect((await Product.findById(product._id)).quantity).toBe(3);

        const product2 = await createProduct({ price: 100, quantity: 1 });
        const order2 = await createOrder({
            items: [{ product: product2._id, name: product2.name, quantity: 2, price: 100, stockStatus: 'done' }],
            totalPrice: 200
        });
        stripeService.createRefund.mockResolvedValueOnce({
            id: 're_cancel_falla',
            amount: 20000,
            status: 'pending'
        });
        await cancelOrder(order2._id).expect(200);
        await sendWebhook(app, refundEvent({
            id: 're_cancel_falla',
            payment_intent: order2.stripePaymentIntentId,
            amount: 20000,
            status: 'failed',
            metadata: { orderId: order2._id.toString(), purpose: 'order_cancel' }
        }, 'refund.failed')).expect(200);
        expect((await Order.findById(order2._id)).orderStatus).toBe('entregado');
        expect((await Product.findById(product2._id)).quantity).toBe(1);

        const retried = await cancelOrder(order2._id).expect(200);
        expect(retried.body.orderStatus).toBe('cancelado');
        expect((await Product.findById(product2._id)).quantity).toBe(3);
        expect(stripeService.createRefund.mock.calls[stripeService.createRefund.mock.calls.length - 1][1].idempotencyKey)
            .toBe(`order-cancel-refund-${order2._id}-1`);
    });

    test('cancelar un pedido sin pagar expira la sesión y libera reserva y cupón', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const coupon = await Coupon.create({
            code: 'DIEZ',
            discount: 10,
            type: 'percentage',
            expiryDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
            isActive: true
        });
        const created = await createCheckoutOrder(product, {
            couponCode: 'DIEZ',
            expectedTotal: 90
        }).expect(200);
        const orderId = created.body.orderId;
        expect((await Product.findById(product._id)).quantity).toBe(4);
        expect((await Coupon.findById(coupon._id)).usedCount).toBe(1);

        const response = await cancelOrder(orderId).expect(200);
        expect(response.body.orderStatus).toBe('cancelado');
        expect(response.body.paymentStatus).toBe('rechazado');
        expect(stripeService.expireCheckoutSession).toHaveBeenCalledWith(created.body.sessionId);
        expect(stripeService.createRefund).not.toHaveBeenCalled();
        expect((await Product.findById(product._id)).quantity).toBe(5);
        const rawCoupon = await Coupon.findById(coupon._id).select('+reservedOrderIds');
        expect(rawCoupon.usedCount).toBe(0);
        expect(rawCoupon.reservedOrderIds || []).toHaveLength(0);
        const rawOrder = await getRawOrder(orderId);
        expect(rawOrder.reservationStatus).toBe('released');

        await cancelOrder(orderId).expect(200);
        expect(stripeService.expireCheckoutSession).toHaveBeenCalledTimes(1);
        expect((await Product.findById(product._id)).quantity).toBe(5);
    });

    test('cancelar un pedido sin pagar cuya reserva ya caducó y liberó no repone existencias otra vez', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckoutOrder(product).expect(200);
        const order = await Order.findById(created.body.orderId);
        await releaseOrderReservation(order);
        await markOrderReservationReleased(order._id);
        expect((await Product.findById(product._id)).quantity).toBe(5);
        await Order.updateOne(
            { _id: order._id },
            { $set: { reservationStatus: 'released', paymentStatus: 'rechazado' } }
        );

        const response = await cancelOrder(order._id).expect(200);
        expect(response.body.orderStatus).toBe('cancelado');
        expect(await Product.findById(product._id).then((p) => p.quantity)).toBe(5);
        expect(stripeService.retrieveCheckoutSession).not.toHaveBeenCalled();
        expect(stripeService.createRefund).not.toHaveBeenCalled();
    });

    test('cancelar un pedido cuya sesión ya estaba cobrada lo trata como pagado y reembolsa', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckoutOrder(product).expect(200);
        const orderId = created.body.orderId;
        stripeService.retrieveCheckoutSession.mockResolvedValueOnce({
            id: created.body.sessionId,
            status: 'complete',
            payment_status: 'paid',
            amount_total: 10000,
            currency: 'eur',
            payment_intent: 'pi_sesion_pagada',
            metadata: { orderId }
        });

        const response = await cancelOrder(orderId).expect(200);
        expect(response.body.orderStatus).toBe('cancelado');
        expect(response.body.paymentStatus).toBe('pagado');
        expect(stripeService.createRefund).toHaveBeenCalledTimes(1);
        const [params] = stripeService.createRefund.mock.calls[0];
        expect(params.amount).toBe(10000);
        expect(params.payment_intent).toBe('pi_sesion_pagada');
        expect((await Product.findById(product._id)).quantity).toBe(5);
        const stored = await Order.findById(orderId);
        expect(stored.refundedAmount).toBe(100);
        expect(stored.invoiceNumber).toBeTruthy();
    });

    test('el aviso de pago de un pedido ya cancelado no lo reactiva: reembolsa y es idempotente', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckoutOrder(product).expect(200);
        const orderId = created.body.orderId;
        await cancelOrder(orderId).expect(200);
        expect((await Product.findById(product._id)).quantity).toBe(5);

        const order = await Order.findById(orderId);
        const event = checkoutEvent(
            {
                ...order.toObject(),
                stripePaymentIntentId: 'pi_tardio'
            },
            created.body.sessionId,
            { payment_intent: 'pi_tardio' }
        );
        await sendWebhook(app, event).expect(200);

        let stored = await Order.findById(orderId);
        expect(stored.orderStatus).toBe('cancelado');
        expect(stored.paymentStatus).toBe('pagado');
        expect(stored.invoiceNumber).toBeUndefined();
        expect(stored.fulfilledAt).toBeUndefined();
        expect(stored.refundedAmount).toBe(100);
        expect(stripeService.createRefund).toHaveBeenCalledTimes(1);
        expect(stripeService.createRefund.mock.calls[0][0].amount).toBe(10000);
        expect(stripeService.createRefund.mock.calls[0][0].metadata.purpose).toBe('order_cancel');
        expect((await Product.findById(product._id)).quantity).toBe(5);

        await sendWebhook(app, event).expect(200);
        stored = await Order.findById(orderId);
        expect(stored.refundedAmount).toBe(100);
        expect(stripeService.createRefund).toHaveBeenCalledTimes(1);
        expect((await Product.findById(product._id)).quantity).toBe(5);
        expect(await Refund.countDocuments({ order: orderId })).toBe(1);
    });

    test('devolución parcial: el tope no incluye envío y por defecto no repone; el importe se valida y se respeta', async () => {
        const product = await createProduct({ price: 50, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 50, stockStatus: 'done' }],
            itemsPrice: 100,
            shippingPrice: 10,
            totalPrice: 110
        });
        const partial = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product._id.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        expect(partial.body.return.refundAmount).toBe(50);

        const returnId = partial.body.return._id;
        await markReturn(returnId, { status: 'aprobada' }).expect(200);
        await markReturn(returnId, { status: 'recibida' }).expect(200);
        const tooHigh = await markReturn(returnId, { status: 'reembolsada', refundAmount: 50.01 }).expect(400);
        expect(tooHigh.body.code).toBe('REFUND_AMOUNT_EXCEEDS_CAP');

        const done = await markReturn(returnId, { status: 'reembolsada', refundAmount: 40 }).expect(200);
        expect(done.body.return.status).toBe('reembolsada');
        expect(done.body.return.restock).toBe(false);
        const [params] = stripeService.createRefund.mock.calls[0];
        expect(params.amount).toBe(4000);
        expect((await Product.findById(product._id)).quantity).toBe(0);
        expect((await Order.findById(order._id)).refundedAmount).toBe(40);
    });

    test('devolución del pedido entero: el tope por defecto incluye el envío', async () => {
        const product = await createProduct({ price: 50, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 50, stockStatus: 'done' }],
            itemsPrice: 100,
            shippingPrice: 10,
            totalPrice: 110
        });

        const full = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product._id.toString(), quantity: 2 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        expect(full.body.return.refundAmount).toBe(110);
    });

    test('devoluciones parciales sucesivas no superan lo pagado y el envío no se suma en parciales', async () => {
        const product = await createProduct({ price: 50, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 50, stockStatus: 'done' }],
            itemsPrice: 100,
            shippingPrice: 10,
            totalPrice: 110
        });

        const firstCreated = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product._id.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        expect(firstCreated.body.return.refundAmount).toBe(50);
        await markReturn(firstCreated.body.return._id, { status: 'aprobada' }).expect(200);
        await markReturn(firstCreated.body.return._id, { status: 'recibida' }).expect(200);
        await markReturn(firstCreated.body.return._id, {
            status: 'reembolsada',
            refundAmount: 50
        }).expect(200);
        expect(stripeService.createRefund.mock.calls[0][0].amount).toBe(5000);

        const secondCreated = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product._id.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        expect(secondCreated.body.return.refundAmount).toBe(50);
        await markReturn(secondCreated.body.return._id, { status: 'aprobada' }).expect(200);
        await markReturn(secondCreated.body.return._id, { status: 'recibida' }).expect(200);
        const tooHigh = await markReturn(secondCreated.body.return._id, {
            status: 'reembolsada',
            refundAmount: 50.01
        }).expect(400);
        expect(tooHigh.body.code).toBe('REFUND_AMOUNT_EXCEEDS_CAP');
        await markReturn(secondCreated.body.return._id, {
            status: 'reembolsada',
            refundAmount: 50
        }).expect(200);
        expect(stripeService.createRefund).toHaveBeenCalledTimes(2);
        expect(stripeService.createRefund.mock.calls[1][0].amount).toBe(5000);
        const stored = await Order.findById(order._id);
        expect(stored.refundedAmount).toBe(100);

        await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product._id.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(400);
    });

    test('reembolso 0 no llama a Stripe y sí repone si el aparato es revendible', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const returnRequest = await createReturn(order, {
            status: 'recibida',
            refundAmount: 100,
            restock: false
        });

        const response = await markReturn(returnRequest._id, {
            status: 'reembolsada',
            refundAmount: 0,
            restock: true
        }).expect(200);
        expect(response.body.return.status).toBe('reembolsada');
        expect(response.body.return.restock).toBe(true);
        expect(response.body.return.restockedAt).toBeTruthy();
        expect((await Return.findById(returnRequest._id)).restockedAt).toBeInstanceOf(Date);
        expect(stripeService.createRefund).not.toHaveBeenCalled();
        expect((await Product.findById(product._id)).quantity).toBe(1);
        expect((await Order.findById(order._id)).refundedAmount).toBe(0);
    });

    test('producto borrado al reponer: la devolución se cierra sin error ni datos internos', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const returnRequest = await createReturn(order, {
            status: 'recibida',
            refundAmount: 100,
            restock: true
        });
        await Product.deleteOne({ _id: product._id });

        const response = await markReturn(returnRequest._id, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: true
        }).expect(200);
        expect(response.body.return.status).toBe('reembolsada');
        expect(response.body.return.restockedAt).toBeTruthy();
        expect((await Return.findById(returnRequest._id)).restockedAt).toBeInstanceOf(Date);
        expect(stripeService.createRefund.mock.calls[0][0].amount).toBe(10000);
    });

    test('si falla el reembolso de una devolución no se marca reembolsada ni repone y se puede reintentar', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const returnRequest = await createReturn(order, {
            status: 'recibida',
            refundAmount: 100,
            restock: true
        });
        jest.spyOn(console, 'error').mockImplementation(() => {});
        stripeService.createRefund.mockRejectedValueOnce(new Error('secreto sk_test_no_mostrar'));

        const failed = await markReturn(returnRequest._id, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: true
        }).expect(502);
        expect(JSON.stringify(failed.body)).not.toMatch(/secreto|sk_test|stack/i);
        let storedReturn = await Return.findById(returnRequest._id);
        expect(storedReturn.status).toBe('recibida');
        expect(storedReturn.refundStatus).toBe('fallido');
        expect(storedReturn.refundedAt).toBeUndefined();
        expect((await Product.findById(product._id)).quantity).toBe(0);
        expect((await Order.findById(order._id)).refundedAmount).toBe(0);
        expect(await Refund.countDocuments({ return: returnRequest._id })).toBe(0);

        const retried = await markReturn(returnRequest._id, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: true
        }).expect(200);
        expect(retried.body.return.status).toBe('reembolsada');
        expect(stripeService.createRefund).toHaveBeenCalledTimes(2);
        expect(stripeService.createRefund.mock.calls[1][1].idempotencyKey).toBe(
            `return-refund-${returnRequest._id}-0`
        );
        expect((await Product.findById(product._id)).quantity).toBe(1);
        storedReturn = await Return.findById(returnRequest._id);
        expect(storedReturn.refundStatus).toBe('completado');
        expect((await Order.findById(order._id)).refundedAmount).toBe(100);
    });

    test('devolución pendiente y avisos de reembolso desordenados o repetidos', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const returnRequest = await createReturn(order, {
            status: 'recibida',
            refundAmount: 100,
            restock: true
        });
        stripeService.createRefund.mockResolvedValueOnce({
            id: 're_pendiente_1',
            amount: 10000,
            status: 'pending'
        });

        const pending = await markReturn(returnRequest._id, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: true
        }).expect(200);
        expect(pending.body.refundPending).toBe(true);
        expect(pending.body.return.status).toBe('recibida');
        expect(pending.body.return.refundStatus).toBe('procesando');
        expect((await Product.findById(product._id)).quantity).toBe(0);
        expect((await Order.findById(order._id)).refundedAmount).toBe(0);

        // Un reembolso pendiente bloquea otros cambios de estado.
        await markReturn(returnRequest._id, { status: 'rechazada' }).expect(409);

        const header = {
            id: 're_pendiente_1',
            payment_intent: order.stripePaymentIntentId,
            amount: 10000,
            status: 'succeeded',
            metadata: {
                orderId: order._id.toString(),
                returnId: returnRequest._id.toString(),
                purpose: 'return'
            }
        };
        await sendWebhook(app, refundEvent(header, 'refund.updated')).expect(200);

        let storedReturn = await Return.findById(returnRequest._id);
        expect(storedReturn.status).toBe('reembolsada');
        expect(storedReturn.refundStatus).toBe('completado');
        expect(storedReturn.restockedAt).toBeInstanceOf(Date);
        expect((await Product.findById(product._id)).quantity).toBe(1);
        expect((await Order.findById(order._id)).refundedAmount).toBe(100);

        // Avisos repetidos y uno viejo de pending después de succeeded no duplican ni bajan el estado.
        await sendWebhook(app, refundEvent(header, 'refund.updated')).expect(200);
        await sendWebhook(app, refundEvent({ ...header, status: 'pending' }, 'refund.updated')).expect(200);
        storedReturn = await Return.findById(returnRequest._id);
        expect(storedReturn.status).toBe('reembolsada');
        expect((await Product.findById(product._id)).quantity).toBe(1);
        expect((await Order.findById(order._id)).refundedAmount).toBe(100);
        expect((await Refund.findOne({ refundId: 're_pendiente_1' })).status).toBe('succeeded');
    });

    test('aviso de reembolso fallido deja la devolución sin cerrar y el reintento usa otra clave', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const returnRequest = await createReturn(order, {
            status: 'recibida',
            refundAmount: 100,
            restock: true
        });
        stripeService.createRefund.mockResolvedValueOnce({
            id: 're_pendiente_falla',
            amount: 10000,
            status: 'pending'
        });
        await markReturn(returnRequest._id, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: true
        }).expect(200);

        const header = {
            id: 're_pendiente_falla',
            payment_intent: order.stripePaymentIntentId,
            amount: 10000,
            status: 'failed',
            metadata: {
                orderId: order._id.toString(),
                returnId: returnRequest._id.toString(),
                purpose: 'return'
            }
        };
        await sendWebhook(app, refundEvent({ ...header, status: 'failed' }, 'refund.failed')).expect(200);
        let storedReturn = await Return.findById(returnRequest._id);
        expect(storedReturn.status).toBe('recibida');
        expect(storedReturn.refundStatus).toBe('fallido');
        expect((await Product.findById(product._id)).quantity).toBe(0);

        const retried = await markReturn(returnRequest._id, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: true
        }).expect(200);
        expect(retried.body.return.status).toBe('reembolsada');
        expect(stripeService.createRefund).toHaveBeenCalledTimes(2);
        expect(stripeService.createRefund.mock.calls[0][1].idempotencyKey).toBe(
            `return-refund-${returnRequest._id}-0`
        );
        expect(stripeService.createRefund.mock.calls[1][1].idempotencyKey).toBe(
            `return-refund-${returnRequest._id}-1`
        );
        expect((await Product.findById(product._id)).quantity).toBe(1);
    });

    test('reembolsos hechos desde el panel de Stripe se registran por payment_intent y bajan los ingresos', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100,
            createdAt: new Date(),
            updatedAt: new Date()
        });
        const fullyRefundedOrder = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 40, stockStatus: 'done' }],
            totalPrice: 40
        });

        await sendWebhook(app, refundEvent({
            id: 're_panel_1',
            payment_intent: order.stripePaymentIntentId,
            amount: 3000,
            status: 'succeeded'
        }, 'refund.created')).expect(200);
        await sendWebhook(app, refundEvent({
            id: 're_panel_1',
            payment_intent: order.stripePaymentIntentId,
            amount: 3000,
            status: 'succeeded'
        }, 'refund.updated')).expect(200);
        await sendWebhook(app, refundEvent({
            id: 're_panel_2',
            payment_intent: order.stripePaymentIntentId,
            amount: 2000,
            status: 'succeeded'
        }, 'refund.created')).expect(200);
        await sendWebhook(app, refundEvent({
            id: 're_panel_fallo',
            payment_intent: order.stripePaymentIntentId,
            amount: 1000,
            status: 'failed'
        }, 'refund.failed')).expect(200);

        expect((await Order.findById(order._id)).refundedAmount).toBe(50);
        expect((await Refund.find({ order: order._id })).map((r) => r.status).sort()).toEqual([
            'failed',
            'succeeded',
            'succeeded'
        ]);

        // Reembolso total desde el panel de otro pedido: no suma ingresos.
        await sendWebhook(app, refundEvent({
            id: 're_panel_3',
            payment_intent: fullyRefundedOrder.stripePaymentIntentId,
            amount: 4000,
            status: 'succeeded'
        }, 'refund.created')).expect(200);
        expect((await Order.findById(fullyRefundedOrder._id)).refundedAmount).toBe(40);

        const stats = await request(app)
            .get('/api/admin/sales-stats?period=30')
            .set('x-auth-token', adminToken)
            .expect(200);
        expect(stats.body.summary.totalRevenue).toBe(50);
        expect(stats.body.salesByDay[0].revenue).toBe(50);
        expect(stats.body.summary.avgOrderValue).toBe(50);
        const productRevenue = stats.body.topProducts.reduce((sum, item) => sum + item.revenue, 0);
        expect(productRevenue).toBe(50);
        const categoryRevenue = stats.body.salesByCategory.reduce((sum, item) => sum + item.revenue, 0);
        expect(categoryRevenue).toBe(50);
    });

    test('pedidos antiguos sin cobro en Stripe: avisan, no llaman a Stripe y se pueden cancelar o cerrar la devolución', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const oldOrder = await createOrder({
            paymentFlow: 'legacy',
            paymentMethod: 'transferencia',
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });

        const cancelResponse = await cancelOrder(oldOrder._id).expect(200);
        expect(cancelResponse.body.orderStatus).toBe('cancelado');
        expect(cancelResponse.body.manualRefund).toBe(true);
        expect(cancelResponse.body.warning).toMatch(/Stripe|mano/i);
        expect(stripeService.createRefund).not.toHaveBeenCalled();
        expect(cancelResponse.body.paymentStatus).toBe('pagado');

        const oldOrder2Product = await createProduct({ price: 100, quantity: 0 });
        const oldOrder2 = await createOrder({
            paymentFlow: 'legacy',
            paymentMethod: 'contrareembolso',
            items: [{ product: oldOrder2Product._id, name: oldOrder2Product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const returnRequest = await createReturn(oldOrder2, {
            status: 'recibida',
            refundAmount: 100,
            restock: true
        });
        const returnResponse = await markReturn(returnRequest._id, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: true
        }).expect(200);
        expect(returnResponse.body.return.status).toBe('reembolsada');
        expect(returnResponse.body.manualRefund).toBe(true);
        expect(returnResponse.body.warning).toMatch(/Stripe|mano/i);
        expect(stripeService.createRefund).not.toHaveBeenCalled();
        expect((await Product.findById(oldOrder2Product._id)).quantity).toBe(1);

        // El estado de pago ya no se puede cambiar a mano.
        await request(app)
            .put(`/api/order/${oldOrder2._id}/payment`)
            .set('x-auth-token', adminToken)
            .send({ paymentStatus: 'rechazado' })
            .expect(404);
        expect((await Order.findById(oldOrder2._id)).paymentStatus).toBe('pagado');
    });

    test('cancelar un pedido antiguo repone todas sus líneas y un cancelado antiguo no se toca', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const oldOrder = await createOrder({
            paymentFlow: 'legacy',
            paymentMethod: 'transferencia',
            items: [{ product: product._id, name: product.name, quantity: 2, price: 100 }],
            itemsPrice: 200,
            totalPrice: 200
        });
        await cancelOrder(oldOrder._id).expect(200);
        expect((await Order.findById(oldOrder._id)).orderStatus).toBe('cancelado');
        expect((await Order.findById(oldOrder._id)).cancelledAt).toBeInstanceOf(Date);
        expect((await Product.findById(product._id)).quantity).toBe(2);

        const alreadyCancelled = await createOrder({
            paymentFlow: 'legacy',
            paymentMethod: 'transferencia',
            orderStatus: 'cancelado',
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        await cancelOrder(alreadyCancelled._id).expect(200);
        expect((await Product.findById(product._id)).quantity).toBe(2);
    });

    test('cancelar un pedido de Checkout pagado con existencias aún apartadas las libera', async () => {
        const product = await createProduct({ price: 100, quantity: 5 });
        const created = await createCheckoutOrder(product).expect(200);
        const orderId = created.body.orderId;
        await Order.updateOne(
            { _id: orderId },
            { $set: { paymentStatus: 'pagado', stripePaymentIntentId: 'pi_reservado_sin_descontar' } }
        );
        const before = await getRawProduct(product._id);
        expect(before.quantity).toBe(4);
        expect(before.reservedOrderIds.map(String)).toContain(orderId);
        expect((await Order.findById(orderId)).items[0].stockStatus).not.toBe('done');

        const response = await cancelOrder(orderId).expect(200);
        expect(response.body.orderStatus).toBe('cancelado');
        expect(stripeService.createRefund).toHaveBeenCalledTimes(1);
        expect(stripeService.createRefund.mock.calls[0][0].amount).toBe(10000);
        const after = await getRawProduct(product._id);
        expect(after.quantity).toBe(5);
        expect(after.reservedOrderIds || []).not.toContain(orderId);
    });

    test('un pedido cancelado no se reactiva y no se cambia con reembolso pendiente ni con operación reclamada', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const cancelled = await createOrder({
            orderStatus: 'cancelado',
            cancelledAt: new Date(),
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const reactivate = await request(app)
            .put(`/api/order/${cancelled._id}/status`)
            .set('x-auth-token', adminToken)
            .send({ orderStatus: 'enviado' })
            .expect(409);
        expect(JSON.stringify(reactivate.body)).not.toMatch(/stack|CastError/i);
        expect((await Order.findById(cancelled._id)).orderStatus).toBe('cancelado');

        const pendingOrder = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        stripeService.createRefund.mockResolvedValueOnce({
            id: 're_pendiente_para_estado',
            amount: 10000,
            status: 'pending'
        });
        await cancelOrder(pendingOrder._id).expect(200);
        const blockedByPending = await request(app)
            .put(`/api/order/${pendingOrder._id}/status`)
            .set('x-auth-token', adminToken)
            .send({ orderStatus: 'enviado' })
            .expect(409);
        expect(blockedByPending.body.code).toBe('REFUND_PENDING');
        expect((await Order.findById(pendingOrder._id)).orderStatus).toBe('entregado');

        const claimedOrder = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        await Order.updateOne(
            { _id: claimedOrder._id },
            { $set: { refundClaimedAt: new Date(), refundClaimToken: 'otra-operacion' } }
        );
        const blockedByClaim = await request(app)
            .put(`/api/order/${claimedOrder._id}/status`)
            .set('x-auth-token', adminToken)
            .send({ orderStatus: 'enviado' })
            .expect(409);
        expect(blockedByClaim.body.code).toBe('ORDER_IN_PROGRESS');
        expect((await Order.findById(claimedOrder._id)).orderStatus).toBe('entregado');
    });

    test('si el webhook de reembolso llega antes que la ruta, la devolución queda reembolsada y la respuesta no dice pendiente', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const returnRequest = await createReturn(order, {
            status: 'recibida',
            refundAmount: 100,
            restock: true
        });
        stripeService.createRefund.mockImplementationOnce(async (params) => {
            await sendWebhook(app, refundEvent({
                id: 're_carrera_ruta_webhook',
                payment_intent: params.payment_intent,
                amount: 10000,
                status: 'succeeded',
                metadata: params.metadata
            }, 'refund.updated')).expect(200);
            return { id: 're_carrera_ruta_webhook', amount: 10000, status: 'pending' };
        });

        const response = await markReturn(returnRequest._id, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: true
        }).expect(200);
        expect(response.body.refundPending).toBeFalsy();
        expect(response.body.return.status).toBe('reembolsada');
        expect(response.body.return.refundStatus).toBe('completado');
        const storedReturn = await Return.findById(returnRequest._id);
        expect(storedReturn.status).toBe('reembolsada');
        expect(storedReturn.refundStatus).toBe('completado');
        expect((await Product.findById(product._id)).quantity).toBe(1);
        expect((await Order.findById(order._id)).refundedAmount).toBe(100);
        expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
    });

    test('si el webhook adelanta la cancelación de la ruta, avisa una sola vez y no devuelve pendiente', async () => {
        process.env.RESEND_API_KEY = 're_inventada_aviso';
        const product = await createProduct({ price: 100, quantity: 1 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 100, stockStatus: 'done' }],
            totalPrice: 200
        });
        stripeService.createRefund.mockImplementationOnce(async (params) => {
            await sendWebhook(app, refundEvent({
                id: 're_cancel_adelantado',
                payment_intent: params.payment_intent,
                amount: 20000,
                status: 'succeeded',
                metadata: params.metadata
            }, 'refund.updated')).expect(200);
            return { id: 're_cancel_adelantado', amount: 20000, status: 'pending' };
        });

        const response = await cancelOrder(order._id).expect(200);
        expect(response.body.orderStatus).toBe('cancelado');
        expect(response.body.refundPending).toBeFalsy();
        expect((await Order.findById(order._id)).refundedAmount).toBe(200);
        expect((await Product.findById(product._id)).quantity).toBe(3);
        expect(await Notification.countDocuments({ relatedOrder: order._id })).toBe(1);
        expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
    });

    test('si el webhook confirma la cancelación pendiente, avisa al cliente una sola vez', async () => {
        process.env.RESEND_API_KEY = 're_inventada_aviso';
        const product = await createProduct({ price: 100, quantity: 1 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 100, stockStatus: 'done' }],
            totalPrice: 200
        });
        stripeService.createRefund.mockResolvedValueOnce({
            id: 're_cancel_avisa',
            amount: 20000,
            status: 'pending'
        });
        await cancelOrder(order._id).expect(200);
        expect(await Notification.countDocuments({ relatedOrder: order._id })).toBe(0);
        expect(emailService.sendEmail).not.toHaveBeenCalled();

        const event = refundEvent({
            id: 're_cancel_avisa',
            payment_intent: order.stripePaymentIntentId,
            amount: 20000,
            status: 'succeeded',
            metadata: { orderId: order._id.toString(), purpose: 'order_cancel' }
        }, 'refund.updated');
        await sendWebhook(app, event).expect(200);
        await sendWebhook(app, event).expect(200);

        expect((await Order.findById(order._id)).orderStatus).toBe('cancelado');
        const notifications = await Notification.find({ relatedOrder: order._id });
        expect(notifications).toHaveLength(1);
        expect(notifications[0].title).toBe('Tu pedido ha sido cancelado');
        expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
        const emailOptions = emailService.sendEmail.mock.calls[0][0];
        expect(emailOptions.to).toBe(user.email);
        expect(JSON.stringify(emailOptions)).toMatch(/cancelado/i);
    });

    test('un reembolso que pasa de succeeded a failed se descuenta, marca fallido y avisa en el panel', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const returnRequest = await createReturn(order, {
            status: 'recibida',
            refundAmount: 100,
            restock: true
        });
        stripeService.createRefund.mockResolvedValueOnce({
            id: 're_cambia_a_fallido',
            amount: 10000,
            status: 'succeeded'
        });
        await markReturn(returnRequest._id, {
            status: 'reembolsada',
            refundAmount: 100,
            restock: true
        }).expect(200);
        expect((await Order.findById(order._id)).refundedAmount).toBe(100);
        expect((await Return.findById(returnRequest._id)).refundStatus).toBe('completado');

        const failedEvent = refundEvent({
            id: 're_cambia_a_fallido',
            payment_intent: order.stripePaymentIntentId,
            amount: 10000,
            status: 'failed',
            metadata: {
                orderId: order._id.toString(),
                returnId: returnRequest._id.toString(),
                purpose: 'return'
            }
        }, 'refund.failed');
        await sendWebhook(app, failedEvent).expect(200);
        await sendWebhook(app, failedEvent).expect(200);

        expect((await Order.findById(order._id)).refundedAmount).toBe(0);
        let storedReturn = await Return.findById(returnRequest._id);
        expect(storedReturn.status).toBe('reembolsada');
        expect(storedReturn.refundStatus).toBe('fallido');
        expect((await Refund.findOne({ refundId: 're_cambia_a_fallido' })).status).toBe('failed');

        // Un aviso succeeded antiguo después del fallo no vuelve a sumar.
        await sendWebhook(app, refundEvent({
            id: 're_cambia_a_fallido',
            payment_intent: order.stripePaymentIntentId,
            amount: 10000,
            status: 'succeeded',
            metadata: {
                orderId: order._id.toString(),
                returnId: returnRequest._id.toString(),
                purpose: 'return'
            }
        }, 'refund.updated')).expect(200);
        expect((await Order.findById(order._id)).refundedAmount).toBe(0);
        storedReturn = await Return.findById(returnRequest._id);
        expect(storedReturn.refundStatus).toBe('fallido');

        const returnsPanel = await request(app)
            .get('/api/returns/admin/all')
            .set('x-auth-token', adminToken)
            .expect(200);
        const panelReturn = returnsPanel.body.returns.find((item) => item._id === returnRequest._id.toString());
        expect(panelReturn.refundStatus).toBe('fallido');

        const orderDetail = await request(app)
            .get(`/api/order/${order._id}`)
            .set('x-auth-token', adminToken)
            .expect(200);
        expect(orderDetail.body.refundFailed).toBe(true);
        expect(orderDetail.body.failedRefundAmount).toBe(100);
        expect(orderDetail.body.refundWarning).toMatch(/mano|fall/i);
    });

    test('un reembolso de cancelación que pasa a failed queda avisado en el detalle del pedido', async () => {
        const product = await createProduct({ price: 100, quantity: 1 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 2, price: 100, stockStatus: 'done' }],
            totalPrice: 200
        });
        await cancelOrder(order._id).expect(200);
        const refund = await Refund.findOne({ order: order._id, purpose: 'order_cancel' });
        await sendWebhook(app, refundEvent({
            id: refund.refundId,
            payment_intent: order.stripePaymentIntentId,
            amount: 20000,
            status: 'failed',
            metadata: { orderId: order._id.toString(), purpose: 'order_cancel' }
        }, 'refund.updated')).expect(200);

        expect((await Order.findById(order._id)).orderStatus).toBe('cancelado');
        expect((await Order.findById(order._id)).refundedAmount).toBe(0);
        const orderDetail = await request(app)
            .get(`/api/order/${order._id}`)
            .set('x-auth-token', adminToken)
            .expect(200);
        expect(orderDetail.body.refundFailed).toBe(true);
        expect(orderDetail.body.failedRefundAmount).toBe(200);
        expect(orderDetail.body.refundWarning).toMatch(/mano|fall/i);
    });

    test('sin permiso de administrador no se puede cancelar ni cerrar devoluciones; datos internos a salvo', async () => {
        const product = await createProduct({ price: 100, quantity: 0 });
        const order = await createOrder({
            items: [{ product: product._id, name: product.name, quantity: 1, price: 100, stockStatus: 'done' }],
            totalPrice: 100
        });
        const returnRequest = await createReturn(order, {
            status: 'recibida',
            refundAmount: 100
        });

        await cancelOrder(order._id, token).expect(403);
        await cancelOrder(order._id, otherToken).expect(403);
        await markReturn(returnRequest._id, { status: 'reembolsada' }, token).expect(403);
        expect(stripeService.createRefund).not.toHaveBeenCalled();
        expect((await Order.findById(order._id)).orderStatus).toBe('entregado');
        expect((await Return.findById(returnRequest._id)).status).toBe('recibida');

        const missing = await markReturn(new mongoose.Types.ObjectId(), { status: 'reembolsada' }).expect(404);
        expect(JSON.stringify(missing.body)).not.toMatch(/stack|CastError|Mongo/i);
    });
});
