const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

jest.mock('stripe', () => {
  const create = jest.fn();
  const stripeFactory = jest.fn(() => ({
    paymentIntents: { create }
  }));
  stripeFactory.__create = create;
  return stripeFactory;
});

const stripeFactory = require('stripe');
const mockPaymentIntentsCreate = stripeFactory.__create;

const orderRoutes = require('../routes/order.route');
const stripeRoutes = require('../routes/stripe.route');
const productRoutes = require('../routes/product.route');
const Product = require('../models/Product');
const Category = require('../models/Category');
const Coupon = require('../models/Coupon');
const Order = require('../models/Order');
const User = require('../models/User');
const { orderConfirmationEmail } = require('../services/emailService');
const {
  VAT_RATE_PERCENT,
  toCents,
  fromCents,
  isDiscountActive,
  calculateCouponDiscount,
  calculateTotals
} = require('../services/pricingService');

const createApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/order', orderRoutes);
  app.use('/api/stripe', stripeRoutes);
  app.use('/api/product', productRoutes);
  return app;
};

const shippingAddress = {
  fullName: 'Cliente Pruebas',
  address: 'Calle Prueba 1',
  city: 'Ciudad Prueba',
  postalCode: '28001',
  country: 'España',
  phone: '600000000',
  email: 'cliente@pruebas.test'
};

describe('Precios, IVA, rebajas y cupones', () => {
  let app;
  let category;
  let user;
  let token;

  const createProduct = (overrides = {}) => Product.create({
    name: overrides.name || 'Producto de pruebas',
    description: 'Descripción de pruebas',
    price: overrides.price ?? 100,
    category: category._id,
    quantity: overrides.quantity ?? 10,
    ...overrides
  });

  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'pruebas-precios' });
    app = createApp();
    category = await Category.create({ name: 'Categoría precios' });
    user = await User.create({
      name: 'Usuario precios',
      email: 'precios@pruebas.test',
      password: 'inventada'
    });
    token = jwt.sign({ user: { id: user._id.toString(), role: 0 } }, process.env.JWT_SECRET);
  });

  beforeEach(() => {
    mockPaymentIntentsCreate.mockReset();
    mockPaymentIntentsCreate.mockResolvedValue({
      id: 'pi_prueba',
      client_secret: 'pi_prueba_secret'
    });
  });

  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test('convierte importes a céntimos enteros sin pérdidas', () => {
    expect(toCents(19.99)).toBe(1999);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(fromCents(1999)).toBe(19.99);
    expect(fromCents(10000)).toBe(100);
  });

  test('un producto de 100 € cuesta 100 € con el IVA desglosado dentro', async () => {
    const product = await createProduct({ price: 100 });

    const response = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: product._id.toString(), quantity: 1, price: 1 }] })
      .expect(200);

    expect(response.body.itemsPrice).toBe(100);
    expect(response.body.discountAmount).toBe(0);
    expect(response.body.shippingPrice).toBe(0);
    expect(response.body.taxPrice).toBe(17.36);
    expect(response.body.baseImponible).toBe(82.64);
    expect(response.body.totalPrice).toBe(100);
    expect(response.body.taxRate).toBe(VAT_RATE_PERCENT);
    expect(response.body.totalCents).toBe(10000);
    expect(response.body.taxPriceCents).toBe(1736);
    expect(response.body.lines[0].unitPrice).toBe(100);
  });

  test('aplica la rebaja vigente en el momento del cálculo y no la caducada ni la futura', async () => {
    const now = new Date();
    const ayer = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const manana = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const activo = await createProduct({
      name: 'Rebaja vigente',
      price: 100,
      discount: { active: true, percentage: 20, startDate: ayer, endDate: manana }
    });
    const caducado = await createProduct({
      name: 'Rebaja caducada',
      price: 100,
      quantity: 5
    });
    const futuro = await createProduct({
      name: 'Rebaja futura',
      price: 100,
      quantity: 5
    });

    // Simula que se guardaron con descuento y luego cambió el tiempo sin volver a guardar.
    await Product.collection.updateOne(
      { _id: caducado._id },
      {
        $set: {
          isOnSale: true,
          finalPrice: 80,
          'discount.active': true,
          'discount.percentage': 20,
          'discount.startDate': new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000),
          'discount.endDate': ayer
        }
      }
    );
    await Product.collection.updateOne(
      { _id: futuro._id },
      {
        $set: {
          isOnSale: true,
          finalPrice: 80,
          'discount.active': true,
          'discount.percentage': 20,
          'discount.startDate': manana,
          'discount.endDate': new Date(now.getTime() + 10 * 24 * 60 * 60 * 1000)
        }
      }
    );

    const vigenteQuote = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: activo._id.toString(), quantity: 1 }] })
      .expect(200);
    expect(vigenteQuote.body.totalPrice).toBe(80);
    expect(vigenteQuote.body.taxPrice).toBe(13.88);

    const caducadoQuote = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: caducado._id.toString(), quantity: 1 }] })
      .expect(200);
    expect(caducadoQuote.body.totalPrice).toBe(100);
    expect(caducadoQuote.body.lines[0].unitPrice).toBe(100);

    const futuroQuote = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: futuro._id.toString(), quantity: 1 }] })
      .expect(200);
    expect(futuroQuote.body.totalPrice).toBe(100);
    expect(futuroQuote.body.lines[0].unitPrice).toBe(100);

    // La ficha también mira las fechas al responder, no el finalPrice guardado.
    const fichaCaducada = await request(app)
      .get(`/api/product/${caducado._id}`)
      .expect(200);
    expect(fichaCaducada.body.isOnSale).toBe(false);
    expect(fichaCaducada.body.finalPrice).toBe(100);

    const fichaVigente = await request(app)
      .get(`/api/product/${activo._id}`)
      .expect(200);
    expect(fichaVigente.body.isOnSale).toBe(true);
    expect(fichaVigente.body.finalPrice).toBe(80);

    const listado = await request(app)
      .get('/api/product/list?limit=100')
      .expect(200);
    const caducadoEnListado = listado.body.find((p) => p._id === caducado._id.toString());
    expect(caducadoEnListado.finalPrice).toBe(100);
    expect(caducadoEnListado.isOnSale).toBe(false);

    expect(isDiscountActive({ discount: { active: true, percentage: 20, endDate: ayer } }, now)).toBe(false);
    expect(isDiscountActive({ discount: { active: true, percentage: 20, startDate: manana } }, now)).toBe(false);
  });

  test('redondea rebaja, descuento y total en céntimos enteros', async () => {
    const product = await createProduct({
      price: 19.99,
      discount: { active: true, percentage: 10 }
    });

    const response = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: product._id.toString(), quantity: 3 }] })
      .expect(200);

    expect(response.body.lines[0].unitPrice).toBe(17.99);
    expect(response.body.lines[0].unitPriceCents).toBe(1799);
    expect(response.body.itemsPrice).toBe(53.97);
    expect(response.body.totalPrice).toBe(53.97);
    expect(response.body.taxPrice).toBe(9.37);
    expect(response.body.baseImponible).toBe(44.60);

    const coupon = {
      code: 'QUINCE',
      discount: 15,
      type: 'percentage',
      minPurchase: 0,
      maxDiscount: null,
      expiryDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
      isActive: true
    };
    const conCupon = calculateTotals({
      items: [{ product: { _id: 'p', name: 'P', price: 19.99, quantity: 1 }, quantity: 1 }],
      coupon,
      couponCode: 'QUINCE'
    });
    expect(conCupon.discountAmount).toBe(3);
    expect(conCupon.totalPrice).toBe(16.99);
    expect(conCupon.taxPrice).toBe(2.95);
    expect(conCupon.baseImponible).toBe(14.04);

    const conTope = calculateTotals({
      items: [{ product: { _id: 'p', name: 'P', price: 19.99, quantity: 1 }, quantity: 1 }],
      coupon: { ...coupon, maxDiscount: 2 },
      couponCode: 'QUINCE'
    });
    expect(conTope.discountAmount).toBe(2);
    expect(conTope.totalPrice).toBe(17.99);
  });

  test('calcula el cupón sobre el precio con IVA y cubre cupón inválido, caducado, agotado y mínimo', async () => {
    const product = await createProduct({ price: 100, quantity: 20 });
    const manana = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const ayer = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const porcentaje = await Coupon.create({
      code: 'DIEZ',
      discount: 10,
      type: 'percentage',
      expiryDate: manana,
      minPurchase: 0,
      isActive: true
    });
    const minimo = await Coupon.create({
      code: 'MINIMO',
      discount: 10,
      type: 'percentage',
      expiryDate: manana,
      minPurchase: 200,
      isActive: true
    });
    await Coupon.create({
      code: 'CADUCADO',
      discount: 10,
      type: 'percentage',
      expiryDate: ayer,
      isActive: true
    });
    await Coupon.create({
      code: 'AGOTADO',
      discount: 10,
      type: 'percentage',
      expiryDate: manana,
      usageLimit: 1,
      usedCount: 1,
      isActive: true
    });
    const fijoGrande = await Coupon.create({
      code: 'GRANDE',
      discount: 200,
      type: 'fixed',
      expiryDate: manana,
      isActive: true
    });

    const valido = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: product._id.toString(), quantity: 1 }], couponCode: 'diez' })
      .expect(200);
    expect(valido.body.discountAmount).toBe(10);
    expect(valido.body.totalPrice).toBe(90);
    expect(valido.body.taxPrice).toBe(15.62);
    expect(valido.body.baseImponible).toBe(74.38);
    expect(valido.body.coupon).toMatchObject({ applied: true, code: porcentaje.code });

    const sinMinimo = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: product._id.toString(), quantity: 1 }], couponCode: 'MINIMO' })
      .expect(200);
    expect(sinMinimo.body.discountAmount).toBe(0);
    expect(sinMinimo.body.totalPrice).toBe(100);
    expect(sinMinimo.body.coupon).toMatchObject({ applied: false, reason: 'min_purchase' });
    expect(sinMinimo.body.coupon.message).toContain('Compra mínima');

    const caducado = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: product._id.toString(), quantity: 1 }], couponCode: 'CADUCADO' })
      .expect(200);
    expect(caducado.body.discountAmount).toBe(0);
    expect(caducado.body.coupon).toMatchObject({ applied: false, reason: 'expired' });

    const agotado = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: product._id.toString(), quantity: 1 }], couponCode: 'AGOTADO' })
      .expect(200);
    expect(agotado.body.discountAmount).toBe(0);
    expect(agotado.body.coupon).toMatchObject({ applied: false, reason: 'exhausted' });

    const inexistente = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: product._id.toString(), quantity: 1 }], couponCode: 'NOEXISTE' })
      .expect(200);
    expect(inexistente.body.discountAmount).toBe(0);
    expect(inexistente.body.coupon).toMatchObject({ applied: false, reason: 'not_found' });
    expect(inexistente.body.coupon.message).toBe('Cupón no encontrado');

    const excesivo = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: product._id.toString(), quantity: 1 }], couponCode: 'GRANDE' })
      .expect(200);
    expect(excesivo.body.discountAmount).toBe(100);
    expect(excesivo.body.totalPrice).toBe(0);
    expect(excesivo.body.totalCents).toBe(0);
    expect(excesivo.body.belowStripeMinimum).toBe(true);
    expect(excesivo.body.coupon.applied).toBe(true);

    // El modelo de cupón también usa el mismo cálculo.
    const result = calculateCouponDiscount(fijoGrande, toCents(100));
    expect(result.discountCents).toBe(10000);
    expect(calculateCouponDiscount(minimo, toCents(100)).reason).toBe('min_purchase');
    expect(calculateTotals({
      items: [{ product: { _id: 'x', name: 'X', price: 100 }, quantity: 1 }],
      coupon: porcentaje,
      couponCode: 'DIEZ'
    }).totalPrice).toBe(90);
  });

  test('rechaza cantidades no enteras, cero, negativas, listas vacías y productos inexistentes', async () => {
    const product = await createProduct({ price: 100, quantity: 5 });
    const id = product._id.toString();
    const inexistente = new mongoose.Types.ObjectId().toString();

    for (const quantity of [1.5, 0, -1, '2', null, undefined]) {
      const response = await request(app)
        .post('/api/order/quote')
        .send({ items: [{ product: id, quantity }] })
        .expect(400);
      expect(response.body.code).toBe('INVALID_QUANTITY');
      expect(response.body).not.toHaveProperty('stack');
    }

    const vacio = await request(app)
      .post('/api/order/quote')
      .send({ items: [] })
      .expect(400);
    expect(vacio.body.code).toBe('EMPTY_CART');

    const sinItems = await request(app)
      .post('/api/order/quote')
      .send({})
      .expect(400);
    expect(sinItems.body.code).toBe('EMPTY_CART');

    const noExiste = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: inexistente, quantity: 1 }] })
      .expect(404);
    expect(noExiste.body.msg).toBe('Producto no encontrado');

    const malId = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: 'no-es-un-id', quantity: 1 }] })
      .expect(404);
    expect(malId.body.msg).toBe('Producto no encontrado');
  });

  test('rechaza existencias insuficientes también sumando líneas repetidas del mismo producto', async () => {
    const product = await createProduct({ price: 100, quantity: 3 });
    const id = product._id.toString();

    const demasiado = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: id, quantity: 4 }] })
      .expect(400);
    expect(demasiado.body.code).toBe('INSUFFICIENT_STOCK');

    const repetidas = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: id, quantity: 2 }, { product: id, quantity: 2 }] })
      .expect(400);
    expect(repetidas.body.code).toBe('INSUFFICIENT_STOCK');

    const justo = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: id, quantity: 2 }, { product: id, quantity: 1 }] })
      .expect(200);
    expect(justo.body.lines).toHaveLength(1);
    expect(justo.body.lines[0].quantity).toBe(3);
    expect(justo.body.totalPrice).toBe(300);
  });

  test('crea el pedido con los importes del servidor y rechaza si el total esperado ha cambiado', async () => {
    const product = await createProduct({ price: 100, quantity: 5 });

    const changed = await request(app)
      .post('/api/order')
      .set('x-auth-token', token)
      .send({
        items: [{ product: product._id.toString(), quantity: 1, price: 1 }],
        shippingAddress,
        paymentMethod: 'transferencia',
        expectedTotal: 121
      })
      .expect(409);
    expect(changed.body.code).toBe('TOTAL_CHANGED');
    expect(changed.body.breakdown.totalPrice).toBe(100);

    const created = await request(app)
      .post('/api/order')
      .set('x-auth-token', token)
      .send({
        items: [{ product: product._id.toString(), quantity: 1, price: 1 }],
        shippingAddress,
        paymentMethod: 'transferencia',
        expectedTotal: 100
      })
      .expect(201);

    expect(created.body.totalPrice).toBe(100);
    expect(created.body.itemsPrice).toBe(100);
    expect(created.body.taxPrice).toBe(17.36);
    expect(created.body.discountAmount).toBe(0);
    expect(created.body.pricingVersion).toBe(2);
    expect(created.body.items[0].price).toBe(100);
    expect(created.body.paymentStatus).toBe('pendiente');

    const after = await Product.findById(product._id);
    expect(after.quantity).toBe(4);

    const email = orderConfirmationEmail('Cliente', 'cliente@example.com', {
      orderNumber: created.body.orderNumber,
      products: created.body.items,
      totalPrice: created.body.totalPrice,
      itemsPrice: created.body.itemsPrice,
      discountAmount: created.body.discountAmount,
      taxPrice: created.body.taxPrice,
      shippingPrice: created.body.shippingPrice,
      pricingVersion: created.body.pricingVersion,
      shippingAddress,
      paymentMethod: created.body.paymentMethod
    });
    expect(email.html).toContain('Total: 100.00€');
    expect(email.html).toContain('IVA (21% incluido): 17.36€');
    expect(email.html).toContain('Base imponible: 82.64€');
  });

  test('el pedido con cupón descuenta sobre el precio con IVA y actualiza el uso del cupón', async () => {
    const product = await createProduct({ price: 100, quantity: 5 });
    const coupon = await Coupon.create({
      code: 'PEDIDO10',
      discount: 10,
      type: 'percentage',
      expiryDate: new Date(Date.now() + 24 * 60 * 60 * 1000),
      isActive: true
    });

    const quote = await request(app)
      .post('/api/order/quote')
      .send({ items: [{ product: product._id.toString(), quantity: 1 }], couponCode: 'PEDIDO10' })
      .expect(200);

    const created = await request(app)
      .post('/api/order')
      .set('x-auth-token', token)
      .send({
        items: [{ product: product._id.toString(), quantity: 1 }],
        shippingAddress,
        paymentMethod: 'transferencia',
        couponCode: 'PEDIDO10',
        expectedTotal: quote.body.totalPrice
      })
      .expect(201);

    expect(created.body.discountAmount).toBe(10);
    expect(created.body.totalPrice).toBe(90);
    expect(created.body.taxPrice).toBe(15.62);
    expect(created.body.coupon).toMatchObject({ code: 'PEDIDO10', discount: 10, type: 'percentage' });

    const updatedCoupon = await Coupon.findById(coupon._id);
    expect(updatedCoupon.usedCount).toBe(1);
  });

  test('el importe cobrado en Stripe y PayPal sale del servidor y no del navegador', async () => {
    const product = await createProduct({ price: 100, quantity: 5 });
    const id = product._id.toString();

    const card = await request(app)
      .post('/api/stripe/create-payment-intent')
      .set('x-auth-token', token)
      .send({
        amount: 1,
        items: [{ product: id, quantity: 1 }],
        paymentMethodType: 'card',
        expectedTotal: 100
      })
      .expect(200);

    expect(card.body.totalPrice).toBe(100);
    expect(card.body.amount).toBe(10000);
    expect(mockPaymentIntentsCreate).toHaveBeenCalledWith(expect.objectContaining({
      amount: 10000,
      currency: 'eur',
      payment_method_types: ['card']
    }));

    mockPaymentIntentsCreate.mockClear();

    const paypal = await request(app)
      .post('/api/stripe/create-payment-intent')
      .set('x-auth-token', token)
      .send({
        amount: 1,
        items: [{ product: id, quantity: 1 }],
        paymentMethodType: 'paypal'
      })
      .expect(200);
    expect(paypal.body.amount).toBe(10000);
    expect(mockPaymentIntentsCreate).toHaveBeenCalledWith(expect.objectContaining({
      amount: 10000,
      payment_method_types: ['paypal']
    }));

    mockPaymentIntentsCreate.mockClear();

    const legacyRoute = await request(app)
      .post('/api/order/create-payment-intent')
      .set('x-auth-token', token)
      .send({
        amount: 1,
        items: [{ product: id, quantity: 1 }],
        expectedTotal: 100
      })
      .expect(200);
    expect(legacyRoute.body.amount).toBe(10000);
    expect(mockPaymentIntentsCreate).toHaveBeenCalledWith(expect.objectContaining({
      amount: 10000
    }));

    mockPaymentIntentsCreate.mockClear();

    const changed = await request(app)
      .post('/api/stripe/create-payment-intent')
      .set('x-auth-token', token)
      .send({
        items: [{ product: id, quantity: 1 }],
        paymentMethodType: 'card',
        expectedTotal: 121
      })
      .expect(409);
    expect(changed.body.code).toBe('TOTAL_CHANGED');
    expect(mockPaymentIntentsCreate).not.toHaveBeenCalled();

    const cheap = await createProduct({ name: 'Producto barato', price: 0.4, quantity: 2 });
    const below = await request(app)
      .post('/api/stripe/create-payment-intent')
      .set('x-auth-token', token)
      .send({
        items: [{ product: cheap._id.toString(), quantity: 1 }],
        paymentMethodType: 'card',
        expectedTotal: 0.4
      })
      .expect(400);
    expect(below.body.code).toBe('BELOW_STRIPE_MINIMUM');
    expect(mockPaymentIntentsCreate).not.toHaveBeenCalled();
  });

  test('un pedido antiguo conserva sus importes y su forma de pintar', async () => {
    const oldOrderId = new mongoose.Types.ObjectId();
    await Order.collection.insertOne({
      _id: oldOrderId,
      user: user._id,
      items: [{
        product: new mongoose.Types.ObjectId(),
        name: 'Producto antiguo',
        quantity: 1,
        price: 100
      }],
      shippingAddress,
      paymentMethod: 'transferencia',
      paymentStatus: 'pendiente',
      discountAmount: 0,
      itemsPrice: 100,
      shippingPrice: 0,
      taxPrice: 21,
      totalPrice: 121,
      orderStatus: 'pendiente',
      orderNumber: 'ORD-20260101-12345',
      createdAt: new Date('2026-01-01T10:00:00Z'),
      updatedAt: new Date('2026-01-01T10:00:00Z')
    });

    const response = await request(app)
      .get(`/api/order/${oldOrderId}`)
      .set('x-auth-token', token)
      .expect(200);

    expect(response.body.itemsPrice).toBe(100);
    expect(response.body.taxPrice).toBe(21);
    expect(response.body.totalPrice).toBe(121);
    expect(response.body.pricingVersion === undefined || response.body.pricingVersion === 1).toBe(true);

    const oldEmail = orderConfirmationEmail('Cliente', 'cliente@example.com', {
      orderNumber: 'ORD-20260101-12345',
      products: [{ name: 'Producto antiguo', quantity: 1, price: 100 }],
      totalPrice: 121,
      shippingAddress,
      paymentMethod: 'transferencia'
    });
    expect(oldEmail.html).toContain('Total: 121.00€');
    expect(oldEmail.html).not.toContain('IVA (21% incluido)');
  });
});
