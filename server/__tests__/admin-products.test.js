const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const adminRoutes = require('../routes/admin.route');
const Product = require('../models/Product');
const Category = require('../models/Category');
const User = require('../models/User');

const createApp = () => {
  const app = express();
  app.use('/api/admin', adminRoutes);
  return app;
};

describe('GET /api/admin/products', () => {
  let app;
  let adminToken;
  let userToken;

  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'pruebas-admin-productos' });
    app = createApp();

    const admin = await User.create({
      name: 'Admin de pruebas',
      email: 'admin-productos@pruebas.test',
      password: 'inventada',
      role: 1
    });
    const user = await User.create({
      name: 'Usuario de pruebas',
      email: 'usuario-productos@pruebas.test',
      password: 'inventada',
      role: 0
    });

    adminToken = jwt.sign({ user: { id: admin._id.toString(), role: 1 } }, process.env.JWT_SECRET);
    userToken = jwt.sign({ user: { id: user._id.toString(), role: 0 } }, process.env.JWT_SECRET);

    const categoria = await Category.create({ name: 'Lavadoras admin' });
    const categoriaBorrada = await Category.create({ name: 'Categoría borrada' });

    await Product.create([
      {
        name: 'Producto activo de pruebas',
        description: 'Descripción de pruebas',
        price: 499,
        category: categoria._id,
        quantity: 5,
        isActive: true
      },
      {
        name: 'Producto inactivo de pruebas',
        description: 'Descripción de pruebas',
        price: 299,
        category: categoria._id,
        quantity: 0,
        isActive: false
      },
      {
        name: 'Producto sin categoría de pruebas',
        description: 'Descripción de pruebas',
        price: 199,
        category: categoriaBorrada._id,
        quantity: 2,
        isActive: true
      }
    ]);

    await categoriaBorrada.deleteOne();
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test('rechaza peticiones sin sesión', async () => {
    const response = await request(app)
      .get('/api/admin/products')
      .expect(401);

    expect(response.body).toHaveProperty('error');
  });

  test('rechaza a usuarios que no son administradores', async () => {
    const response = await request(app)
      .get('/api/admin/products')
      .set('x-auth-token', userToken)
      .expect(403);

    expect(response.body).toHaveProperty('error');
  });

  test('devuelve todos los productos, también los inactivos y con categoría borrada', async () => {
    const response = await request(app)
      .get('/api/admin/products')
      .set('x-auth-token', adminToken)
      .expect(200);

    expect(Array.isArray(response.body)).toBe(true);
    expect(response.body).toHaveLength(3);
    expect(response.body.map((product) => product.name)).toEqual(
      expect.arrayContaining([
        'Producto activo de pruebas',
        'Producto inactivo de pruebas',
        'Producto sin categoría de pruebas'
      ])
    );

    const activo = response.body.find((product) => product.name === 'Producto activo de pruebas');
    expect(activo.category.name).toBe('Lavadoras admin');

    const sinCategoria = response.body.find((product) => product.name === 'Producto sin categoría de pruebas');
    expect(sinCategoria.category).toBeNull();
  });
});
