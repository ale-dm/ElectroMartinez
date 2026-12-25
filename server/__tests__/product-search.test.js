const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const productRoutes = require('../routes/product.route');
const Product = require('../models/Product');
const Category = require('../models/Category');

const createApp = () => {
  const app = express();
  app.use('/api/product', productRoutes);
  return app;
};

describe('GET /api/product/search', () => {
  let mongod;
  let app;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    app = createApp();

    const lavadoras = await Category.create({ name: 'Lavadoras' });
    const frio = await Category.create({ name: 'Frigoríficos' });

    await Product.create([
      {
        name: 'Lavadora Bosch Serie 6',
        description: 'Lavadora de carga frontal',
        price: 599,
        category: lavadoras._id,
        brand: 'Bosch'
      },
      {
        name: 'Lavadora Balay',
        description: 'Lavadora sencilla',
        price: 399,
        category: lavadoras._id,
        brand: 'Balay'
      },
      {
        name: 'Frigorífico combi',
        description: 'Nevera combi',
        price: 799,
        category: frio._id,
        brand: 'Miele'
      },
      {
        name: 'Frigorifico sin tilde',
        description: 'Nevera sin tilde en el nombre',
        price: 699,
        category: frio._id,
        brand: 'Siemens'
      },
      {
        name: 'Modelo X',
        description: 'Producto cuyo nombre no coincide',
        price: 299,
        category: lavadoras._id,
        brand: 'Zanussi'
      }
    ]);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    if (mongod) {
      await mongod.stop();
    }
  });

  test('no falla con símbolos de expresión regular', async () => {
    for (const search of ['(', '+']) {
      const response = await request(app)
        .get('/api/product/search')
        .query({ search })
        .expect(200);

      expect(Array.isArray(response.body)).toBe(true);
    }
  });

  test('encuentra sin distinguir tildes en los dos sentidos', async () => {
    const sinTilde = await request(app)
      .get('/api/product/search')
      .query({ search: 'frigorifico' })
      .expect(200);

    expect(sinTilde.body.map((p) => p.name)).toEqual(
      expect.arrayContaining(['Frigorífico combi', 'Frigorifico sin tilde'])
    );

    const conTilde = await request(app)
      .get('/api/product/search')
      .query({ search: 'frigorífico' })
      .expect(200);

    expect(conTilde.body.map((p) => p.name)).toEqual(
      expect.arrayContaining(['Frigorífico combi', 'Frigorifico sin tilde'])
    );
  });

  test('busca por marca sin distinguir mayúsculas', async () => {
    const response = await request(app)
      .get('/api/product/search')
      .query({ search: 'miele' })
      .expect(200);

    expect(response.body.map((p) => p.name)).toEqual(['Frigorífico combi']);
  });

  test('busca por categoría', async () => {
    const response = await request(app)
      .get('/api/product/search')
      .query({ search: 'lavadora' })
      .expect(200);

    expect(response.body.map((p) => p.name)).toEqual(
      expect.arrayContaining(['Lavadora Bosch Serie 6', 'Lavadora Balay', 'Modelo X'])
    );
    expect(response.body).toHaveLength(3);
  });

  test('rechaza parámetros repetidos o de tipo incorrecto', async () => {
    const response = await request(app)
      .get('/api/product/search?search=a&search=b')
      .expect(400);

    expect(response.body).toHaveProperty('error');
    expect(JSON.stringify(response.body)).not.toMatch(/Mongo|stack|SyntaxError/i);
  });

  test('rechaza textos demasiado largos', async () => {
    const response = await request(app)
      .get('/api/product/search')
      .query({ search: 'a'.repeat(500) })
      .expect(400);

    expect(response.body).toHaveProperty('error');
  });
});
