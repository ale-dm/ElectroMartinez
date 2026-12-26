const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const productRoutes = require('../routes/product.route');
const adminRoutes = require('../routes/admin.route');
const Product = require('../models/Product');
const Category = require('../models/Category');
const User = require('../models/User');
const ViewedProduct = require('../models/ViewedProduct');
const { INTERNAL_PRODUCT_FIELDS } = require('../services/productVisibility');

const createApp = () => {
    const app = express();
    app.use(express.json());
    app.use('/api/product', productRoutes);
    app.use('/api/admin', adminRoutes);
    return app;
};

const expectNoInternalFields = (body) => {
    const text = JSON.stringify(body);
    for (const field of INTERNAL_PRODUCT_FIELDS) {
        expect(text).not.toContain(`"${field}"`);
    }
};

const expectInternalFields = (product) => {
    expect(product.costPrice).toBe(60);
    expect(product.wholesalePrice).toBe(80);
    expect(product.supplier).toBe('Proveedor Pruebas');
    expect(product.warehouseLocation).toBe('Pasillo 4');
    expect(product.minStock).toBe(2);
    expect(product.maxStock).toBe(20);
    expect(product.restockDays).toBe(7);
};

describe('Campos internos de Product', () => {
    let app;
    let category;
    let product;
    let adminToken;
    let userToken;
    let expiredToken;

    beforeAll(async () => {
        await mongoose.connect(process.env.MONGO_URL, { dbName: 'pruebas-campos-internos-productos' });
        app = createApp();

        const admin = await User.create({
            name: 'Admin pruebas',
            email: 'admin-internos@pruebas.test',
            password: 'inventada',
            role: 1
        });
        const user = await User.create({
            name: 'Cliente pruebas',
            email: 'cliente-internos@pruebas.test',
            password: 'inventada',
            role: 0
        });

        adminToken = jwt.sign({ user: { id: admin._id.toString(), role: 1 } }, process.env.JWT_SECRET);
        userToken = jwt.sign({ user: { id: user._id.toString(), role: 0 } }, process.env.JWT_SECRET);
        expiredToken = jwt.sign(
            { user: { id: user._id.toString(), role: 0 } },
            process.env.JWT_SECRET,
            { expiresIn: -60 }
        );

        category = await Category.create({ name: 'Lavadoras pruebas' });
        product = await Product.create({
            name: 'Lavadora con datos internos',
            description: 'Descripción de pruebas',
            price: 100,
            category: category._id,
            brand: 'Bosch',
            sku: 'LAV-INTERNA-1',
            quantity: 5,
            featured: true,
            isActive: true,
            costPrice: 60,
            wholesalePrice: 80,
            supplier: 'Proveedor Pruebas',
            warehouseLocation: 'Pasillo 4',
            minStock: 2,
            maxStock: 20,
            restockDays: 7,
            discount: { active: true, percentage: 10 }
        });

        await Product.create({
            name: 'Horno para recomendaciones',
            description: 'Producto que no se ha visto',
            price: 150,
            category: category._id,
            brand: 'Siemens',
            sku: 'HOR-REC-1',
            quantity: 3,
            isActive: true,
            costPrice: 90,
            wholesalePrice: 120,
            supplier: 'Proveedor Pruebas',
            warehouseLocation: 'Pasillo 5',
            minStock: 2,
            maxStock: 20,
            restockDays: 5
        });

        await ViewedProduct.create({ user: user._id, product: product._id });
    });

    afterAll(async () => {
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });

    const publicRequests = (token) => {
        const withToken = (req) => (token ? req.set('x-auth-token', token) : req);
        return [
            ['list', () => withToken(request(app).get('/api/product/list?limit=100'))],
            ['featured', () => withToken(request(app).get('/api/product/featured'))],
            ['by-category', () => withToken(request(app).get(`/api/product/by-category/${category.slug}`))],
            ['filter', () => withToken(request(app).post('/api/product/filter')).send({
                filters: { brand: 'Bosch' },
                sortBy: 'price',
                order: 'asc',
                limit: 10
            })],
            ['search', () => withToken(request(app).get('/api/product/search?search=lavadora'))],
            ['detail', () => withToken(request(app).get(`/api/product/${product._id}`))]
        ];
    };

    const tokenCases = [
        ['sin sesión', undefined],
        ['con token de cliente', () => userToken],
        ['con token caducado', () => expiredToken],
        ['con token inválido', () => 'token-invalido']
    ];

    for (const [label, tokenFactory] of tokenCases) {
        test(`las rutas públicas no devuelven campos internos ${label}`, async () => {
            const token = typeof tokenFactory === 'function' ? tokenFactory() : tokenFactory;
            const requests = publicRequests(token);
            for (const [, makeRequest] of requests) {
                const response = await makeRequest();
                expect([200, 201]).toContain(response.status);
                expectNoInternalFields(response.body);

                const products = Array.isArray(response.body)
                    ? response.body
                    : response.body.products || [response.body];
                expect(products.length).toBeGreaterThan(0);
                for (const item of products) {
                    expect(item).not.toHaveProperty('costPrice');
                    expect(item).not.toHaveProperty('wholesalePrice');
                    expect(item).not.toHaveProperty('supplier');
                    expect(item).not.toHaveProperty('warehouseLocation');
                    expect(item).not.toHaveProperty('minStock');
                    expect(item).not.toHaveProperty('maxStock');
                    expect(item).not.toHaveProperty('restockDays');
                }
            }
        });
    }

    test('las rutas de cliente autenticado tampoco devuelven campos internos', async () => {
        const recommendations = await request(app)
            .get('/api/product/recommendations')
            .set('x-auth-token', userToken);
        expect(recommendations.status).toBe(200);
        expect(Array.isArray(recommendations.body)).toBe(true);
        expect(recommendations.body.length).toBeGreaterThan(0);
        expectNoInternalFields(recommendations.body);

        const recentlyViewed = await request(app)
            .get('/api/product/recently-viewed')
            .set('x-auth-token', userToken);
        expect(recentlyViewed.status).toBe(200);
        expect(recentlyViewed.body).toHaveLength(1);
        expectNoInternalFields(recentlyViewed.body);
    });

    test('los precios, descuentos y existencias públicos no cambian', async () => {
        const detail = await request(app)
            .get(`/api/product/${product._id}`)
            .expect(200);

        expect(detail.body).toMatchObject({
            price: 100,
            quantity: 5,
            isOnSale: true,
            finalPrice: 90
        });
    });

    test('no se pueden deducir campos internos ordenando o filtrando', async () => {
        for (const sortBy of ['costPrice', 'wholesalePrice', 'supplier', 'minStock']) {
            const response = await request(app)
                .get('/api/product/list')
                .query({ sortBy, order: 'asc' });
            expect(response.status).toBe(400);
            expectNoInternalFields(response.body);
        }

        const filterByInternal = await request(app)
            .post('/api/product/filter')
            .send({ filters: { costPrice: [50, 70] } });
        expect(filterByInternal.status).toBe(400);
        expectNoInternalFields(filterByInternal.body);

        const operatorInjection = await request(app)
            .post('/api/product/filter')
            .send({ filters: { brand: { $ne: null } } });
        expect(operatorInjection.status).toBe(400);

        const priceOperatorInjection = await request(app)
            .post('/api/product/filter')
            .send({ filters: { price: { $gt: 0 } } });
        expect(priceOperatorInjection.status).toBe(400);

        const sortInternal = await request(app)
            .post('/api/product/filter')
            .send({ filters: {}, sortBy: 'costPrice' });
        expect(sortInternal.status).toBe(400);

        const valid = await request(app)
            .post('/api/product/filter')
            .send({ filters: { brand: 'Bosch', price: [80, 120] }, sortBy: 'price', order: 'asc' })
            .expect(200);
        expect(valid.body).toHaveLength(1);
        expectNoInternalFields(valid.body);
    });

    test('el panel de administración ve los campos internos', async () => {
        const list = await request(app)
            .get('/api/admin/products')
            .set('x-auth-token', adminToken)
            .expect(200);
        const listed = list.body.find((item) => item._id === product._id.toString());
        expect(listed).toBeTruthy();
        expectInternalFields(listed);

        const detail = await request(app)
            .get(`/api/admin/products/${product._id}`)
            .set('x-auth-token', adminToken)
            .expect(200);
        expectInternalFields(detail.body);
        expect(detail.body.category.name).toBe('Lavadoras pruebas');
    });

    test('la ruta de administración rechaza sin sesión o a un cliente', async () => {
        await request(app)
            .get(`/api/admin/products/${product._id}`)
            .expect(401);
        await request(app)
            .get(`/api/admin/products/${product._id}`)
            .set('x-auth-token', userToken)
            .expect(403);
    });

    test('un administrador autenticado sigue viendo los campos internos en la ficha', async () => {
        const response = await request(app)
            .get(`/api/product/${product._id}`)
            .set('x-auth-token', adminToken)
            .expect(200);
        expectInternalFields(response.body);
    });

    test('actualizar desde el panel conserva los campos internos', async () => {
        const response = await request(app)
            .put(`/api/product/${product._id}`)
            .set('x-auth-token', adminToken)
            .send({ name: 'Lavadora editada', price: 120 })
            .expect(200);

        expect(response.body.name).toBe('Lavadora editada');
        expect(response.body.price).toBe(120);
        expectInternalFields(response.body);

        const saved = await Product.findById(product._id);
        expect(saved.name).toBe('Lavadora editada');
        expect(saved.price).toBe(120);
        expectInternalFields(saved);
    });
});
