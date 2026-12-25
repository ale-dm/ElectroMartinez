const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const productRoutes = require('../routes/product.route');
const Product = require('../models/Product');
const Category = require('../models/Category');

const createApp = () => {
  const app = express();
  app.use('/api/product', productRoutes);
  return app;
};

describe('GET /api/product/search', () => {
  let app;

  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'pruebas-buscador' });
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
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test('no falla con símbolos de expresión regular', async () => {
    for (const search of ['(', '+', '*', '\\', '[', ')']) {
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

  test('limita el número de resultados al valor pedido', async () => {
    const category = await Category.findOne({ name: 'Lavadoras' });
    for (let i = 1; i <= 8; i += 1) {
      await Product.create({
        name: `Horno de prueba ${i}`,
        description: 'Horno para probar el límite',
        price: 100 + i,
        category: category._id
      });
    }

    const limited = await request(app)
      .get('/api/product/search')
      .query({ search: 'Horno de prueba', limit: 6 })
      .expect(200);

    expect(limited.body).toHaveLength(6);

    const all = await request(app)
      .get('/api/product/search')
      .query({ search: 'Horno de prueba' })
      .expect(200);

    expect(all.body).toHaveLength(8);
  });

  test('rechaza límites no válidos', async () => {
    for (const limit of ['0', '101', 'abc', '-1']) {
      const response = await request(app)
        .get('/api/product/search')
        .query({ search: 'lavadora', limit })
        .expect(400);

      expect(response.body).toHaveProperty('error');
      expect(JSON.stringify(response.body)).not.toMatch(/Mongo|stack|SyntaxError/i);
    }

    const repeated = await request(app)
      .get('/api/product/search?search=lavadora&limit=6&limit=7')
      .expect(400);

    expect(repeated.body).toHaveProperty('error');
  });

  test('no devuelve productos inactivos y sí los antiguos sin isActive', async () => {
    const category = await Category.findOne({ name: 'Lavadoras' });

    await Product.create({
      name: 'Producto zanahoria inactivo',
      description: 'No debe salir en la búsqueda',
      price: 10,
      category: category._id,
      isActive: false
    });
    await Product.create({
      name: 'Producto zanahoria activo',
      description: 'Debe salir en la búsqueda',
      price: 20,
      category: category._id
    });
    await Product.collection.insertOne({
      name: 'Producto zanahoria antiguo',
      description: 'Sin campo isActive guardado',
      price: 30,
      category: category._id
    });

    const response = await request(app)
      .get('/api/product/search')
      .query({ search: 'zanahoria' })
      .expect(200);

    const names = response.body.map((product) => product.name);
    expect(names).toEqual(
      expect.arrayContaining(['Producto zanahoria activo', 'Producto zanahoria antiguo'])
    );
    expect(names).toHaveLength(2);
    expect(names).not.toContain('Producto zanahoria inactivo');
  });

  test('devuelve el precio final con descuento calculado por el servidor', async () => {
    const category = await Category.findOne({ name: 'Lavadoras' });
    await Product.create({
      name: 'Horno con oferta única',
      description: 'Horno en oferta',
      price: 200,
      category: category._id,
      discount: { active: true, percentage: 25 }
    });

    const response = await request(app)
      .get('/api/product/search')
      .query({ search: 'Horno con oferta única', limit: 6 })
      .expect(200);

    expect(response.body).toHaveLength(1);
    expect(response.body[0]).toMatchObject({ price: 200, isOnSale: true, finalPrice: 150 });
    expect(response.body[0].discount.percentage).toBe(25);
  });
});
