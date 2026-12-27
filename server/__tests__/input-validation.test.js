const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const authRoutes = require('../routes/auth.route');
const couponRoutes = require('../routes/coupon.route');
const reviewRoutes = require('../routes/review.route');
const returnRoutes = require('../routes/return.route');
const orderRoutes = require('../routes/order.route');
const User = require('../models/User');
const Coupon = require('../models/Coupon');

const createApp = () => {
    const app = express();
    app.use(express.json());
    app.use('/api/user', authRoutes);
    app.use('/api/coupon', couponRoutes);
    app.use('/api/review', reviewRoutes);
    app.use('/api/returns', returnRoutes);
    app.use('/api/order', orderRoutes);
    return app;
};

describe('Validación de tipos en entradas que van a consultas (#65)', () => {
    let app;
    let user;
    let userToken;
    let admin;
    let adminToken;
    let coupon;

    beforeAll(async () => {
        await mongoose.connect(process.env.MONGO_URL, { dbName: 'pruebas-validacion-entradas' });
        app = createApp();

        const password = await bcrypt.hash('ClavePrueba123', 10);
        user = await User.create({
            name: 'Usuario validación',
            email: 'victima@pruebas.test',
            password,
            role: 0
        });
        admin = await User.create({
            name: 'Admin validación',
            email: 'admin-validacion@pruebas.test',
            password,
            role: 1
        });

        userToken = jwt.sign({ user: { id: user._id.toString(), role: 0 } }, process.env.JWT_SECRET);
        adminToken = jwt.sign({ user: { id: admin._id.toString(), role: 1 } }, process.env.JWT_SECRET);

        coupon = await Coupon.create({
            code: 'VALIDACION10',
            discount: 10,
            type: 'percentage',
            expiryDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
            createdBy: admin._id
        });
    });

    afterAll(async () => {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });

    test('inicio de sesión: rechaza objetos operador y emails que no son cadena', async () => {
        const operator = await request(app)
            .post('/api/user/login')
            .send({ email: { $ne: null }, password: 'ClavePrueba123' })
            .expect(400);
        expect(operator.body.errors).toBeDefined();

        const array = await request(app)
            .post('/api/user/login')
            .send({ email: ['victima@pruebas.test'], password: 'ClavePrueba123' })
            .expect(400);
        expect(array.body.errors).toBeDefined();

        const ok = await request(app)
            .post('/api/user/login')
            .send({ email: 'victima@pruebas.test', password: 'ClavePrueba123' })
            .expect(200);
        expect(typeof ok.body.token).toBe('string');
    });

    test('registro y perfil: rechazan campos que no son cadena', async () => {
        await request(app)
            .post('/api/user/register')
            .send({ name: 'Nuevo', email: { $ne: null }, password: '123456' })
            .expect(400);

        await request(app)
            .post('/api/user/register')
            .send({ name: 'Nuevo', email: ['nuevo@pruebas.test'], password: '123456' })
            .expect(400);

        await request(app)
            .put('/api/user/profile')
            .set('x-auth-token', userToken)
            .send({ email: ['victima@pruebas.test'] })
            .expect(400);
    });

    test('cupones: rechazan operadores en validación y administración', async () => {
        await request(app)
            .post('/api/coupon/validate')
            .send({ code: { $ne: null }, subtotal: 100 })
            .expect(400);

        await request(app)
            .post('/api/coupon/admin')
            .set('x-auth-token', adminToken)
            .send({ code: { $ne: null }, discount: 5, type: 'fixed', expiryDate: '2030-01-01' })
            .expect(400);

        await request(app)
            .put(`/api/coupon/admin/${coupon._id}`)
            .set('x-auth-token', adminToken)
            .send({ $set: { discount: 99 } })
            .expect(400);

        const unchanged = await Coupon.findById(coupon._id);
        expect(unchanged.discount).toBe(10);
    });

    test('cupones: aceptan porcentajes con hasta dos decimales y rechazan valores no válidos en ruta y modelo', async () => {
        const expiryDate = '2030-01-01';
        const createPercentage = (code, discount) => request(app)
            .post('/api/coupon/admin')
            .set('x-auth-token', adminToken)
            .send({ code, discount, type: 'percentage', expiryDate });

        const created = await createPercentage('DECIMAL15', 15.5).expect(201);
        expect(created.body.coupon.discount).toBe(15.5);
        expect(created.body.coupon.type).toBe('percentage');
        const couponId = created.body.coupon._id;

        const updated = await request(app)
            .put(`/api/coupon/admin/${couponId}`)
            .set('x-auth-token', adminToken)
            .send({ discount: 15.55 })
            .expect(200);
        expect(updated.body.coupon.discount).toBe(15.55);

        const invalidValues = [
            { code: 'CERO', discount: 0, message: 'mayor que 0' },
            { code: 'NEGATIVO', discount: -5, message: 'mayor que 0' },
            { code: 'MAYOR100', discount: 100.01, message: 'no puede ser mayor que 100' },
            { code: 'TRESDEC', discount: 15.555, message: 'dos decimales' }
        ];
        for (const { code, discount, message } of invalidValues) {
            const invalidCreate = await createPercentage(code, discount).expect(400);
            expect(invalidCreate.body.success).toBe(false);
            expect(invalidCreate.body.message).toMatch(message);
            expect(invalidCreate.body).not.toHaveProperty('error');

            const invalidUpdate = await request(app)
                .put(`/api/coupon/admin/${couponId}`)
                .set('x-auth-token', adminToken)
                .send({ discount })
                .expect(400);
            expect(invalidUpdate.body.success).toBe(false);
            expect(invalidUpdate.body.message).toMatch(message);
            expect(invalidUpdate.body).not.toHaveProperty('error');
        }

        const unchanged = await Coupon.findById(couponId);
        expect(unchanged.discount).toBe(15.55);
        expect(await Coupon.findOne({ code: 'TRESDEC' })).toBeNull();

        const integerCoupon = await request(app)
            .put(`/api/coupon/admin/${coupon._id}`)
            .set('x-auth-token', adminToken)
            .send({ description: 'Cupón entero ya guardado' })
            .expect(200);
        expect(integerCoupon.body.coupon.discount).toBe(10);

        const fixed = await request(app)
            .post('/api/coupon/admin')
            .set('x-auth-token', adminToken)
            .send({ code: 'FIJO55', discount: 5.5, type: 'fixed', expiryDate })
            .expect(201);
        expect(fixed.body.coupon.discount).toBe(5.5);
        expect(fixed.body.coupon.type).toBe('fixed');

        const base = {
            type: 'percentage',
            expiryDate: new Date(expiryDate),
            isActive: true
        };
        await expect(Coupon.create({ ...base, code: 'MODCERO', discount: 0 }))
            .rejects.toThrow('El porcentaje debe ser mayor que 0');
        await expect(Coupon.create({ ...base, code: 'MODTRES', discount: 15.555 }))
            .rejects.toThrow('El porcentaje admite como máximo dos decimales');
        await expect(Coupon.create({ ...base, code: 'MODCIEN', discount: 100.01 }))
            .rejects.toThrow('El porcentaje no puede ser mayor que 100');
        const modelValid = await Coupon.create({ ...base, code: 'MODDEC', discount: 15.5 });
        expect(modelValid.discount).toBe(15.5);
    });

    test('reseñas: rechazan un producto con operador', async () => {
        const response = await request(app)
            .post('/api/review')
            .set('x-auth-token', userToken)
            .send({ product: { $ne: null }, rating: 5, title: 'Título', comment: 'Comentario' })
            .expect(400);
        expect(response.body.msg).toBe('Datos de reseña no válidos');
    });

    test('devoluciones y pedidos de administración: rechazan tipos no válidos', async () => {
        await request(app)
            .get('/api/returns/admin/all')
            .query({ status: ['pendiente', 'reembolsada'] })
            .set('x-auth-token', adminToken)
            .expect(400);

        await request(app)
            .get('/api/returns/admin/all')
            .query({ status: 'inventado' })
            .set('x-auth-token', adminToken)
            .expect(400);

        await request(app)
            .put(`/api/order/${new mongoose.Types.ObjectId()}/status`)
            .set('x-auth-token', adminToken)
            .send({ orderStatus: { $ne: null } })
            .expect(400);
    });
});
