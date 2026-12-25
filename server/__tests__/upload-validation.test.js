const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const productRoutes = require('../routes/product.route');
const categoryRoutes = require('../routes/category.route');
const brandRoutes = require('../routes/brand.route');
const Product = require('../models/Product');
const Category = require('../models/Category');
const Brand = require('../models/Brand');
const User = require('../models/User');

const createApp = () => {
  const app = express();
  app.use('/api/product', productRoutes);
  app.use('/api/category', categoryRoutes);
  app.use('/api/brand', brandRoutes);
  return app;
};

const imageFile = (name = 'foto.jpg') => ({
  filename: name,
  contentType: 'image/jpeg',
  buffer: Buffer.from('imagen-de-pruebas')
});

const expectSafeError = (response, messagePattern) => {
  expect(response.body).toHaveProperty('error');
  expect(response.body.error).toMatch(messagePattern);
  expect(JSON.stringify(response.body)).not.toMatch(/stack|Mongo|Cloudinary|Error:/i);
};

describe('Validación de subidas de imágenes', () => {
  let app;
  let adminToken;
  let userToken;
  let productId;

  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'pruebas-subidas' });
    app = createApp();

    const admin = await User.create({
      name: 'Admin de pruebas',
      email: 'admin-subidas@pruebas.test',
      password: 'inventada',
      role: 1
    });
    const user = await User.create({
      name: 'Usuario de pruebas',
      email: 'usuario-subidas@pruebas.test',
      password: 'inventada',
      role: 0
    });

    adminToken = jwt.sign({ user: { id: admin._id.toString(), role: 1 } }, process.env.JWT_SECRET);
    userToken = jwt.sign({ user: { id: user._id.toString(), role: 0 } }, process.env.JWT_SECRET);

    const categoria = await Category.create({ name: 'Categoría de subidas' });
    const producto = await Product.create({
      name: 'Producto de subidas',
      description: 'Producto para probar subidas',
      price: 100,
      category: categoria._id
    });
    productId = producto._id.toString();
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test('rechaza sin sesión o sin rol de administrador', async () => {
    await request(app)
      .post('/api/product')
      .attach('images', imageFile().buffer, { filename: 'foto.jpg', contentType: 'image/jpeg' })
      .expect(401);

    await request(app)
      .post('/api/product')
      .set('x-auth-token', userToken)
      .attach('images', imageFile().buffer, { filename: 'foto.jpg', contentType: 'image/jpeg' })
      .expect(403);

    await request(app)
      .put(`/api/product/${productId}`)
      .attach('images', imageFile().buffer, { filename: 'foto.jpg', contentType: 'image/jpeg' })
      .expect(401);

    await request(app)
      .put(`/api/product/${productId}`)
      .set('x-auth-token', userToken)
      .attach('images', imageFile().buffer, { filename: 'foto.jpg', contentType: 'image/jpeg' })
      .expect(403);
  });

  test('producto: rechaza un archivo que no es imagen con un mensaje claro', async () => {
    const response = await request(app)
      .post('/api/product')
      .set('x-auth-token', adminToken)
      .attach('images', Buffer.from('no es una imagen'), {
        filename: 'nota.txt',
        contentType: 'text/plain'
      })
      .expect(400);

    expectSafeError(response, /Solo se permiten archivos de imagen/);
  });

  test('producto: rechaza una imagen de más de 5 MB', async () => {
    const response = await request(app)
      .post('/api/product')
      .set('x-auth-token', adminToken)
      .attach('images', Buffer.alloc(5 * 1024 * 1024 + 1), {
        filename: 'grande.jpg',
        contentType: 'image/jpeg'
      })
      .expect(400);

    expectSafeError(response, /5 MB/);
  });

  test('producto: rechaza más de 5 imágenes en una petición', async () => {
    const req = request(app)
      .post('/api/product')
      .set('x-auth-token', adminToken);

    for (let i = 1; i <= 6; i += 1) {
      req.attach('images', Buffer.from(`imagen-${i}`), {
        filename: `foto-${i}.jpg`,
        contentType: 'image/jpeg'
      });
    }

    const response = await req.expect(400);
    expectSafeError(response, /Máximo 5 imágenes/);
  });

  test('producto: valida la subida también al actualizar', async () => {
    const response = await request(app)
      .put(`/api/product/${productId}`)
      .set('x-auth-token', adminToken)
      .attach('images', Buffer.from('no es una imagen'), {
        filename: 'nota.txt',
        contentType: 'text/plain'
      })
      .expect(400);

    expectSafeError(response, /Solo se permiten archivos de imagen/);
  });

  test('categoría: rechaza más de una imagen y archivos que no son imagen', async () => {
    const tooMany = await request(app)
      .post('/api/category')
      .set('x-auth-token', adminToken)
      .attach('image', imageFile('una.jpg').buffer, { filename: 'una.jpg', contentType: 'image/jpeg' })
      .attach('image', imageFile('dos.jpg').buffer, { filename: 'dos.jpg', contentType: 'image/jpeg' })
      .expect(400);

    expectSafeError(tooMany, /Solo se permite una imagen/);

    const wrongType = await request(app)
      .put(`/api/category/${productId}`)
      .set('x-auth-token', adminToken)
      .attach('image', Buffer.from('no es una imagen'), {
        filename: 'nota.txt',
        contentType: 'text/plain'
      })
      .expect(400);

    expectSafeError(wrongType, /Solo se permiten archivos de imagen/);
  });

  test('marca: rechaza más de una imagen y archivos que no son imagen', async () => {
    const wrongType = await request(app)
      .post('/api/brand')
      .set('x-auth-token', adminToken)
      .attach('image', Buffer.from('no es una imagen'), {
        filename: 'nota.pdf',
        contentType: 'application/pdf'
      })
      .expect(400);

    expectSafeError(wrongType, /Solo se permiten archivos de imagen/);

    const tooMany = await request(app)
      .post('/api/brand')
      .set('x-auth-token', adminToken)
      .attach('image', imageFile('una.jpg').buffer, { filename: 'una.jpg', contentType: 'image/jpeg' })
      .attach('image', imageFile('dos.jpg').buffer, { filename: 'dos.jpg', contentType: 'image/jpeg' })
      .expect(400);

    expectSafeError(tooMany, /Solo se permite una imagen/);
  });

  test('categoría: guardar sin cambiar la foto no la borra y quitarla la elimina', async () => {
    const conImagen = await Category.create({
      name: 'Categoría con foto',
      image: { url: 'https://ejemplo.test/categoria.jpg', public_id: 'categoria-inventada' }
    });

    const conservada = await request(app)
      .put(`/api/category/${conImagen._id}`)
      .set('x-auth-token', adminToken)
      .field('name', 'Categoría con foto editada')
      .expect(200);
    expect(conservada.body.image.url).toBe('https://ejemplo.test/categoria.jpg');

    const sinPublicId = await Category.create({
      name: 'Categoría para quitar foto',
      image: { url: 'https://ejemplo.test/categoria2.jpg' }
    });

    const sinImagen = await request(app)
      .put(`/api/category/${sinPublicId._id}`)
      .set('x-auth-token', adminToken)
      .field('name', 'Categoría sin foto')
      .field('removeImage', 'true')
      .expect(200);
    expect(sinImagen.body.image).toBeNull();
  });

  test('marca: guardar sin cambiar la foto no la borra y quitarla la elimina', async () => {
    const conImagen = await Brand.create({
      name: 'Marca con foto',
      image: { url: 'https://ejemplo.test/marca.jpg', public_id: 'marca-inventada' }
    });

    const conservada = await request(app)
      .put(`/api/brand/${conImagen._id}`)
      .set('x-auth-token', adminToken)
      .field('name', 'Marca con foto editada')
      .expect(200);
    expect(conservada.body.image.url).toBe('https://ejemplo.test/marca.jpg');

    const sinPublicId = await Brand.create({
      name: 'Marca para quitar foto',
      image: { url: 'https://ejemplo.test/marca2.jpg' }
    });

    const sinImagen = await request(app)
      .put(`/api/brand/${sinPublicId._id}`)
      .set('x-auth-token', adminToken)
      .field('name', 'Marca sin foto')
      .field('removeImage', 'true')
      .expect(200);
    expect(sinImagen.body.image).toBeNull();
  });
});
