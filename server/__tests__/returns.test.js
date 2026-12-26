const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const returnRoutes = require('../routes/return.route');
const Return = require('../models/Return');
const Order = require('../models/Order');
const User = require('../models/User');
const { canTransition } = require('../services/returnService');

const createApp = () => {
    const app = express();
    app.use(express.json());
    app.use('/api/returns', returnRoutes);
    return app;
};

const shippingAddress = {
    fullName: 'Cliente Devoluciones',
    address: 'Calle Devolución 1',
    city: 'Ciudad Prueba',
    postalCode: '28001',
    country: 'España',
    phone: '600000002',
    email: 'devoluciones@pruebas.test'
};

describe('Devoluciones: cantidades, importes y estados (#29)', () => {
    let app;
    let user;
    let otherUser;
    let admin;
    let token;
    let otherToken;
    let adminToken;

    const createOrder = async (overrides = {}) => {
        const items = overrides.items || [{
            product: new mongoose.Types.ObjectId(),
            name: 'Producto A',
            quantity: 2,
            price: 50,
            image: ''
        }];
        const computedItems = items.reduce((sum, item) => sum + Number(item.price) * Number(item.quantity), 0);
        const discountAmount = overrides.discountAmount ?? 0;
        const shippingPrice = overrides.shippingPrice ?? 0;
        const itemsPrice = overrides.itemsPrice ?? computedItems;
        const totalPrice = overrides.totalPrice ?? Math.max(0, itemsPrice - discountAmount + shippingPrice);

        const order = new Order({
            user: overrides.user ?? user._id,
            items,
            shippingAddress,
            paymentMethod: 'stripe',
            paymentStatus: 'pagado',
            orderStatus: 'entregado',
            deliveredAt: new Date(),
            pricingVersion: 2,
            discountAmount,
            itemsPrice,
            shippingPrice,
            taxPrice: 0,
            totalPrice,
            ...overrides
        });
        return order.save();
    };

    const makeReturn = async ({ order, items, status = 'pendiente', refundAmount = 0 }) => {
        const returnItems = items || order.items.map((item) => ({
            product: item.product,
            name: item.name,
            quantity: item.quantity,
            price: item.price,
            reason: 'no_lo_quiero'
        }));
        return Return.create({
            user: order.user,
            order: order._id,
            items: returnItems,
            reason: 'no_lo_quiero',
            status,
            refundAmount
        });
    };

    const postReturn = (payload, authToken = token) => (
        request(app)
            .post('/api/returns')
            .set('x-auth-token', authToken)
            .send(payload)
    );

    const putStatus = (returnId, body) => (
        request(app)
            .put(`/api/returns/admin/${returnId}/status`)
            .set('x-auth-token', adminToken)
            .send(body)
    );

    const markRefunded = async (returnId) => {
        await putStatus(returnId, { status: 'aprobada' }).expect(200);
        await putStatus(returnId, { status: 'recibida' }).expect(200);
        await putStatus(returnId, { status: 'reembolsada' }).expect(200);
    };

    beforeAll(async () => {
        await mongoose.connect(process.env.MONGO_URL, { dbName: 'pruebas-devoluciones' });
        await Promise.all([Order.init(), Return.init(), User.init()]);
        app = createApp();
        user = await User.create({
            name: 'Usuario devoluciones',
            email: 'devoluciones-usuario@pruebas.test',
            password: 'inventada'
        });
        otherUser = await User.create({
            name: 'Otro usuario devoluciones',
            email: 'devoluciones-otro@pruebas.test',
            password: 'inventada'
        });
        admin = await User.create({
            name: 'Admin devoluciones',
            email: 'devoluciones-admin@pruebas.test',
            password: 'inventada',
            role: 1
        });
        token = jwt.sign({ user: { id: user._id.toString(), role: 0 } }, process.env.JWT_SECRET);
        otherToken = jwt.sign({ user: { id: otherUser._id.toString(), role: 0 } }, process.env.JWT_SECRET);
        adminToken = jwt.sign({ user: { id: admin._id.toString(), role: 1 } }, process.env.JWT_SECRET);
    });

    beforeEach(async () => {
        await Promise.all([Order.deleteMany({}), Return.deleteMany({})]);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(async () => {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });

    test('crea la devolución con el importe proporcional al descontar el cupón y suma el envío si es el pedido entero', async () => {
        const product = new mongoose.Types.ObjectId();
        const orderWithCoupon = await createOrder({
            items: [{ product, name: 'Nevera', quantity: 2, price: 60 }],
            discountAmount: 30,
            totalPrice: 90
        });

        const response = await postReturn({
            orderId: orderWithCoupon._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);

        expect(response.body.return.refundAmount).toBe(45);
        expect(response.body.return.status).toBe('pendiente');

        const product2 = new mongoose.Types.ObjectId();
        const orderWithShipping = await createOrder({
            items: [{ product: product2, name: 'Lavadora', quantity: 1, price: 100 }],
            shippingPrice: 10,
            totalPrice: 110
        });

        const responseShipping = await postReturn({
            orderId: orderWithShipping._id.toString(),
            items: [{ product: product2.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);

        expect(responseShipping.body.return.refundAmount).toBe(110);
    });

    test('rechaza cantidades inválidas, listas vacías, ids inválidos y productos que no están en el pedido', async () => {
        const product = (await createOrder({
            items: [{ product: new mongoose.Types.ObjectId(), name: 'Producto', quantity: 2, price: 50 }]
        })).items[0].product;
        const order = await Order.findOne({ 'items.product': product });

        const base = {
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        };

        const invalidItems = [
            [],
            null,
            'no-es-una-lista',
            [{}],
            [{ product: product.toString() }],
            [{ product: product.toString(), quantity: 0 }],
            [{ product: product.toString(), quantity: -1 }],
            [{ product: product.toString(), quantity: 1.5 }],
            [{ product: product.toString(), quantity: '1' }],
            [{ product: product.toString(), quantity: true }],
            [{ product: 123, quantity: 1 }],
            [{ product: 'no-es-id', quantity: 1 }],
            [{ product: new mongoose.Types.ObjectId().toString(), quantity: 1 }]
        ];

        for (const items of invalidItems) {
            const response = await postReturn({ ...base, items }).expect(400);
            expect(JSON.stringify(response.body)).not.toMatch(/CastError|ValidationError|stack/i);
        }

        await postReturn({ ...base, orderId: 'no-es-id' }).expect(404);
        await postReturn({ ...base, orderId: new mongoose.Types.ObjectId().toString() }).expect(404);
        await postReturn({ ...base, reason: 'inventado' }).expect(400);
        await postReturn({ ...base, items: [{ product: product.toString(), quantity: 3 }] }).expect(400);
        expect(await Return.countDocuments()).toBe(0);
    });

    test('suma las líneas repetidas del mismo producto en la petición y no permite pasarse', async () => {
        const product = new mongoose.Types.ObjectId();
        const order = await createOrder({
            items: [{ product, name: 'Microondas', quantity: 2, price: 50 }]
        });

        const tooMany = await postReturn({
            orderId: order._id.toString(),
            items: [
                { product: product.toString(), quantity: 2 },
                { product: product.toString(), quantity: 1 }
            ],
            reason: 'no_lo_quiero'
        }).expect(400);
        expect(tooMany.body.code).toBe('QUANTITY_EXCEEDS_PENDING');

        const accepted = await postReturn({
            orderId: order._id.toString(),
            items: [
                { product: product.toString(), quantity: 1 },
                { product: product.toString(), quantity: 1 }
            ],
            reason: 'no_lo_quiero'
        }).expect(201);

        expect(accepted.body.return.items).toHaveLength(1);
        expect(accepted.body.return.items[0].quantity).toBe(2);
        expect(accepted.body.return.refundAmount).toBe(100);
    });

    test('suma las líneas repetidas del mismo producto en el pedido antiguo o nuevo', async () => {
        const product = new mongoose.Types.ObjectId();
        const order = await createOrder({
            items: [
                { product, name: 'Horno', quantity: 1, price: 50 },
                { product, name: 'Horno', quantity: 1, price: 50 }
            ],
            itemsPrice: 100,
            totalPrice: 100
        });

        await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 3 }],
            reason: 'no_lo_quiero'
        }).expect(400);

        const accepted = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 2 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        expect(accepted.body.return.refundAmount).toBe(100);
    });

    test('no deja devolver unidades ya reembolsadas y libera las de devoluciones rechazadas o canceladas', async () => {
        const product = new mongoose.Types.ObjectId();
        const order = await createOrder({
            items: [{ product, name: 'Batidora', quantity: 2, price: 50 }]
        });
        await makeReturn({
            order,
            status: 'reembolsada',
            refundAmount: 50,
            items: [{ product, name: 'Batidora', quantity: 1, price: 50, reason: 'no_lo_quiero' }]
        });

        await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 2 }],
            reason: 'no_lo_quiero'
        }).expect(400);

        const remaining = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        expect(remaining.body.return.refundAmount).toBe(50);

        const productRejected = new mongoose.Types.ObjectId();
        const orderRejected = await createOrder({
            items: [{ product: productRejected, name: 'Tostadora', quantity: 2, price: 50 }]
        });
        await makeReturn({
            order: orderRejected,
            status: 'rechazada',
            items: [{ product: productRejected, name: 'Tostadora', quantity: 2, price: 50, reason: 'no_lo_quiero' }]
        });

        await postReturn({
            orderId: orderRejected._id.toString(),
            items: [{ product: productRejected.toString(), quantity: 2 }],
            reason: 'no_lo_quiero'
        }).expect(201);

        const productCancelled = new mongoose.Types.ObjectId();
        const orderCancelled = await createOrder({
            items: [{ product: productCancelled, name: 'Plancha', quantity: 1, price: 30 }]
        });
        await makeReturn({
            order: orderCancelled,
            status: 'cancelada',
            items: [{ product: productCancelled, name: 'Plancha', quantity: 1, price: 30, reason: 'no_lo_quiero' }]
        });

        const afterCancel = await postReturn({
            orderId: orderCancelled._id.toString(),
            items: [{ product: productCancelled.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        expect(afterCancel.body.return.refundAmount).toBe(30);
    });

    test('reparte sin errores de céntimos entre varias devoluciones parciales y no supera lo pagado', async () => {
        const product = new mongoose.Types.ObjectId();
        const order = await createOrder({
            items: [{ product, name: 'Aspiradora', quantity: 3, price: 34 }],
            discountAmount: 2,
            itemsPrice: 102,
            totalPrice: 100
        });

        const first = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        expect(first.body.return.refundAmount).toBe(33.33);
        await markRefunded(first.body.return._id);

        const second = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        expect(second.body.return.refundAmount).toBe(33.34);
        await markRefunded(second.body.return._id);

        const third = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        expect(third.body.return.refundAmount).toBe(33.33);

        await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(400);
    });

    test('el importe del administrador tiene el mismo tope y 0 es un valor válido', async () => {
        const product = new mongoose.Types.ObjectId();
        const order = await createOrder({
            items: [{ product, name: 'Secadora', quantity: 1, price: 100 }]
        });
        const created = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        const returnId = created.body.return._id;
        expect(created.body.return.refundAmount).toBe(100);

        const tooHigh = await putStatus(returnId, { status: 'aprobada', refundAmount: 100.01 }).expect(400);
        expect(tooHigh.body.code).toBe('REFUND_AMOUNT_EXCEEDS_CAP');
        expect(JSON.stringify(tooHigh.body)).not.toMatch(/stack|CastError/i);

        await putStatus(returnId, { status: 'aprobada', refundAmount: -1 }).expect(400);
        await putStatus(returnId, { status: 'aprobada', refundAmount: '50' }).expect(400);

        const zero = await putStatus(returnId, { status: 'aprobada', refundAmount: 0 }).expect(200);
        expect(zero.body.return.refundAmount).toBe(0);
        const stored = await Return.findById(returnId);
        expect(stored.refundAmount).toBe(0);

        const secondProduct = new mongoose.Types.ObjectId();
        const orderTwo = await createOrder({
            items: [{ product: secondProduct, name: 'Lavavajillas', quantity: 2, price: 50 }]
        });
        const firstReturn = await postReturn({
            orderId: orderTwo._id.toString(),
            items: [{ product: secondProduct.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        await markRefunded(firstReturn.body.return._id);

        const secondReturn = await postReturn({
            orderId: orderTwo._id.toString(),
            items: [{ product: secondProduct.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        await putStatus(secondReturn.body.return._id, { status: 'aprobada', refundAmount: 50.01 }).expect(400);
        const exact = await putStatus(secondReturn.body.return._id, { status: 'aprobada', refundAmount: 50 }).expect(200);
        expect(exact.body.return.refundAmount).toBe(50);
    });

    test('los estados solo avanzan en el orden permitido y una devolución cerrada no se reabre', async () => {
        const product = new mongoose.Types.ObjectId();
        const order = await createOrder({
            items: [{ product, name: 'Freidora', quantity: 1, price: 80 }]
        });
        const created = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        const returnId = created.body.return._id;

        await putStatus(returnId, { status: 'recibida' }).expect(400);
        await putStatus(returnId, { status: 'inspeccion' }).expect(400);
        await putStatus(returnId, { status: 'reembolsada' }).expect(400);
        await putStatus(returnId, { status: 'pendiente' }).expect(400);
        await putStatus(returnId, { status: 'inventado' }).expect(400);

        await putStatus(returnId, { status: 'aprobada' }).expect(200);
        await putStatus(returnId, { status: 'pendiente' }).expect(400);
        await putStatus(returnId, { status: 'cancelada' }).expect(400);
        await putStatus(returnId, { status: 'inspeccion' }).expect(400);
        await putStatus(returnId, { status: 'reembolsada' }).expect(400);

        await putStatus(returnId, { status: 'recibida' }).expect(200);
        await putStatus(returnId, { status: 'aprobada' }).expect(400);
        await putStatus(returnId, { status: 'reembolsada' }).expect(200);

        await putStatus(returnId, { status: 'aprobada' }).expect(400);
        await putStatus(returnId, { status: 'rechazada' }).expect(400);
        await putStatus(returnId, { status: 'cancelada' }).expect(400);
        await putStatus(returnId, { status: 'pendiente' }).expect(400);
    });

    test('la matriz de transiciones permite solo las permitidas', () => {
        const allowed = {
            pendiente: ['aprobada', 'rechazada', 'cancelada'],
            aprobada: ['recibida', 'rechazada'],
            recibida: ['inspeccion', 'reembolsada', 'rechazada'],
            inspeccion: ['reembolsada', 'rechazada'],
            reembolsada: [],
            rechazada: [],
            cancelada: []
        };
        const statuses = Object.keys(allowed);
        for (const from of statuses) {
            for (const to of statuses) {
                expect(canTransition(from, to)).toBe(allowed[from].includes(to));
            }
        }
    });

    test('la ruta de inspección solo pasa a inspeccion desde recibida', async () => {
        const product = new mongoose.Types.ObjectId();
        const order = await createOrder({
            items: [{ product, name: 'Robot', quantity: 1, price: 90 }]
        });

        const pendingReturn = await makeReturn({ order });
        await request(app)
            .put(`/api/returns/admin/${pendingReturn._id}/inspection`)
            .set('x-auth-token', adminToken)
            .send({ condition: 'buen_estado', notes: 'ok' })
            .expect(400);

        const receivedOrder = await createOrder({
            items: [{ product: new mongoose.Types.ObjectId(), name: 'Robot 2', quantity: 1, price: 90 }]
        });
        const receivedReturn = await makeReturn({ order: receivedOrder, status: 'recibida' });
        const inspected = await request(app)
            .put(`/api/returns/admin/${receivedReturn._id}/inspection`)
            .set('x-auth-token', adminToken)
            .send({ condition: 'buen_estado', notes: 'ok' })
            .expect(200);
        expect(inspected.body.return.status).toBe('inspeccion');
        expect(inspected.body.return.inspection.condition).toBe('buen_estado');

        await request(app)
            .put(`/api/returns/admin/${receivedReturn._id}/inspection`)
            .set('x-auth-token', adminToken)
            .send({ condition: 'buen_estado' })
            .expect(400);
    });

    test('la cancelación del cliente solo vale desde pendiente y el panel puede cancelar pendientes', async () => {
        const product = new mongoose.Types.ObjectId();
        const order = await createOrder({
            items: [{ product, name: 'Ventilador', quantity: 1, price: 40 }]
        });

        const pendingReturn = await makeReturn({ order });
        await request(app)
            .delete(`/api/returns/${pendingReturn._id}`)
            .set('x-auth-token', token)
            .expect(200);
        expect((await Return.findById(pendingReturn._id)).status).toBe('cancelada');

        await request(app)
            .delete(`/api/returns/${pendingReturn._id}`)
            .set('x-auth-token', token)
            .expect(400);

        const approvedReturn = await makeReturn({ order: await createOrder({
            items: [{ product: new mongoose.Types.ObjectId(), name: 'Aire', quantity: 1, price: 40 }]
        }), status: 'aprobada' });
        await request(app)
            .delete(`/api/returns/${approvedReturn._id}`)
            .set('x-auth-token', token)
            .expect(400);

        const cancelFromPanel = await makeReturn({ order: await createOrder({
            items: [{ product: new mongoose.Types.ObjectId(), name: 'Calefactor', quantity: 1, price: 40 }]
        }) });
        await putStatus(cancelFromPanel._id, { status: 'cancelada' }).expect(200);
    });

    test('dos peticiones a la vez solo dejan una devolución activa', async () => {
        const product = new mongoose.Types.ObjectId();
        const order = await createOrder({
            items: [{ product, name: 'Cafetera', quantity: 2, price: 50 }]
        });

        const payload = {
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        };
        const [first, second] = await Promise.all([
            postReturn(payload),
            postReturn(payload)
        ]);

        expect([first.status, second.status].sort()).toEqual([201, 400]);
        expect(await Return.countDocuments({ order: order._id })).toBe(1);
        const loser = first.status === 400 ? first : second;
        expect(JSON.stringify(loser.body)).not.toMatch(/stack|E11000|Mongo|ObjectId/i);
    });

    test('un pedido de otra persona no se puede devolver', async () => {
        const product = new mongoose.Types.ObjectId();
        const order = await createOrder({
            items: [{ product, name: 'Impresora', quantity: 1, price: 70 }]
        });
        const response = await postReturn({
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }, otherToken).expect(403);
        expect(response.body.message).toBe('No autorizado');
        expect(await Return.countDocuments()).toBe(0);
    });

    test('acepta pedidos y devoluciones antiguos sin los campos nuevos', async () => {
        const product = new mongoose.Types.ObjectId();
        const rawOrder = {
            _id: new mongoose.Types.ObjectId(),
            user: user._id,
            items: [{ product, name: 'Antiguo', quantity: 2, price: 50, image: '' }],
            shippingAddress,
            paymentMethod: 'contrareembolso',
            paymentStatus: 'pagado',
            orderStatus: 'entregado',
            deliveredAt: new Date(),
            itemsPrice: 100,
            taxPrice: 21,
            totalPrice: 121,
            orderNumber: `ORD-ANTIGUO-${Date.now()}`,
            createdAt: new Date(),
            updatedAt: new Date()
        };
        await Order.collection.insertOne(rawOrder);

        const rawReturn = {
            _id: new mongoose.Types.ObjectId(),
            order: rawOrder._id,
            user: user._id,
            items: [{ product, name: 'Antiguo', quantity: 1, price: 50, reason: 'no_lo_quiero' }],
            reason: 'no_lo_quiero',
            status: 'reembolsada',
            returnNumber: `RMA-ANTIGUA-${Date.now()}`,
            createdAt: new Date(),
            updatedAt: new Date()
        };
        await Return.collection.insertOne(rawReturn);

        const response = await postReturn({
            orderId: rawOrder._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        }).expect(201);
        expect(typeof response.body.return.refundAmount).toBe('number');
        expect(response.body.return.refundAmount).toBe(60.5);
    });

    test('los errores 500 no enseñan el mensaje interno', async () => {
        const product = new mongoose.Types.ObjectId();
        const order = await createOrder({
            items: [{ product, name: 'Televisor', quantity: 1, price: 200 }]
        });
        const payload = {
            orderId: order._id.toString(),
            items: [{ product: product.toString(), quantity: 1 }],
            reason: 'no_lo_quiero'
        };

        jest.spyOn(Return.prototype, 'save').mockRejectedValueOnce(new Error('detalle interno secreto'));
        const postResponse = await postReturn(payload).expect(500);
        expect(postResponse.body).toEqual({ message: 'Error del servidor' });
        expect(JSON.stringify(postResponse.body)).not.toContain('secreto');

        const existing = await makeReturn({ order });
        jest.spyOn(Return, 'findOneAndUpdate').mockImplementationOnce(() => {
            throw new Error('detalle interno secreto');
        });
        const putResponse = await putStatus(existing._id, { status: 'aprobada' }).expect(500);
        expect(putResponse.body).toEqual({ message: 'Error del servidor' });
        expect(JSON.stringify(putResponse.body)).not.toContain('secreto');
    });

    test('ids de devolución inválidos responden 404 sin error interno', async () => {
        for (const id of ['no-es-id', new mongoose.Types.ObjectId().toString()]) {
            await request(app)
                .put(`/api/returns/admin/${id}/status`)
                .set('x-auth-token', adminToken)
                .send({ status: 'aprobada' })
                .expect(404);
            await request(app)
                .put(`/api/returns/admin/${id}/inspection`)
                .set('x-auth-token', adminToken)
                .send({ condition: 'buen_estado' })
                .expect(404);
            await request(app)
                .delete(`/api/returns/${id}`)
                .set('x-auth-token', token)
                .expect(404);
        }
    });
});
