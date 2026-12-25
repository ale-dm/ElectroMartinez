const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const Product = require('../models/Product');
const Coupon = require('../models/Coupon');
const Notification = require('../models/Notification');
const User = require('../models/User');
const auth = require('../middleware/auth');
const adminAuth = require('../middleware/adminAuth');
const { sendEmail, sendEmailWithAttachment, orderConfirmationEmail, orderStatusEmail, invoiceEmail } = require('../services/emailService');
const { generateInvoice } = require('../services/pdfService');
const {
    STRIPE_MINIMUM_CENTS,
    PricingError,
    matchesExpectedTotal,
    resolveCartQuote,
    validateCoupon
} = require('../services/pricingService');
const stripeService = require('../services/stripeService');

const isUnpaidCheckoutOrder = (order) => (
    order.paymentFlow === 'stripe_checkout' && order.paymentStatus !== 'pagado'
);

const rejectUnpaidCheckoutInvoice = (order, res) => {
    if (!isUnpaidCheckoutOrder(order)) return false;
    res.status(409).json({
        code: 'ORDER_NOT_PAID',
        msg: 'La factura solo está disponible cuando el pedido está pagado'
    });
    return true;
};

// @route   POST /api/order/quote
// @desc    Calcular el desglose de precios, descuentos, IVA y total desde la base de datos
// @access  Public
router.post('/quote', async (req, res) => {
    try {
        const { items, couponCode } = req.body || {};
        const { breakdown } = await resolveCartQuote({ items, couponCode });
        res.json(breakdown);
    } catch (error) {
        if (error instanceof PricingError) {
            return res.status(error.status).json({
                ...(error.code ? { code: error.code } : {}),
                msg: error.message
            });
        }
        console.error('Error al calcular el total:', error);
        res.status(500).json({ msg: 'Error al calcular el total' });
    }
});

// @route   POST /api/order/create-payment-intent
// @desc    Crear payment intent de Stripe
// @access  Private
router.post('/create-payment-intent', auth, async (req, res) => {
    try {
        const { items, couponCode, expectedTotal } = req.body || {};
        const { breakdown } = await resolveCartQuote({ items, couponCode });

        if (!matchesExpectedTotal(expectedTotal, breakdown)) {
            return res.status(409).json({
                code: 'TOTAL_CHANGED',
                msg: 'Los precios o el total han cambiado. Revisa el resumen antes de pagar.',
                breakdown
            });
        }

        if (breakdown.totalCents < STRIPE_MINIMUM_CENTS) {
            return res.status(400).json({
                code: 'BELOW_STRIPE_MINIMUM',
                msg: `El importe total (${breakdown.totalPrice.toFixed(2)}€) es inferior al mínimo que admite Stripe (0,50€). Revisa el cupón o elige otro método de pago.`,
                breakdown
            });
        }

        // Crear payment intent en Stripe con el importe calculado por el servidor
        const stripe = stripeService.getStripeClient();
        const paymentIntent = await stripe.paymentIntents.create({
            amount: breakdown.totalCents,
            currency: 'eur',
            automatic_payment_methods: {
                enabled: true,
            },
            metadata: {
                user_id: req.user.id
            }
        });

        res.json({
            clientSecret: paymentIntent.client_secret,
            paymentIntentId: paymentIntent.id,
            amount: breakdown.totalCents,
            totalPrice: breakdown.totalPrice,
            breakdown
        });
    } catch (error) {
        if (error instanceof PricingError) {
            return res.status(error.status).json({
                ...(error.code ? { code: error.code } : {}),
                msg: error.message
            });
        }
        if (error instanceof stripeService.StripeConfigError) {
            console.error('Stripe no disponible:', error.code);
            return res.status(503).json({
                code: error.code,
                msg: error.message
            });
        }
        console.error('Error al crear payment intent:', error && error.type ? error.type : 'stripe_error');
        res.status(500).json({ msg: 'Error al procesar el pago' });
    }
});

// @route   POST /api/order
// @desc    Crear nuevo pedido
// @access  Private
router.post('/', auth, async (req, res) => {
    try {
        const { items, shippingAddress, paymentMethod, stripePaymentMethodId, couponCode, expectedTotal } = req.body || {};

        const { breakdown, items: resolvedItems, coupon } = await resolveCartQuote({ items, couponCode });

        if (!matchesExpectedTotal(expectedTotal, breakdown)) {
            return res.status(409).json({
                code: 'TOTAL_CHANGED',
                msg: 'Los precios o el total han cambiado. Revisa el resumen antes de pagar.',
                breakdown
            });
        }

        const lineByProduct = new Map(breakdown.lines.map((line) => [line.product, line]));

        const orderItems = resolvedItems.map(({ product, quantity }) => {
            const line = lineByProduct.get(String(product._id));
            return {
                product: product._id,
                name: product.name,
                quantity,
                price: line.unitPrice,
                image: product.images && product.images.length > 0 ? product.images[0].url : null
            };
        });

        const couponApplied = Boolean(breakdown.coupon && breakdown.coupon.applied && coupon);
        const couponData = couponApplied
            ? { code: coupon.code, discount: coupon.discount, type: coupon.type }
            : null;

        const orderData = {
            user: req.user.id,
            items: orderItems,
            shippingAddress,
            paymentMethod,
            stripePaymentMethodId: stripePaymentMethodId || null,
            discountAmount: breakdown.discountAmount,
            // Si viene de Stripe, marcar como pagado
            paymentStatus: stripePaymentMethodId ? 'pagado' : 'pendiente',
            itemsPrice: breakdown.itemsPrice,
            shippingPrice: breakdown.shippingPrice,
            taxPrice: breakdown.taxPrice,
            totalPrice: breakdown.totalPrice,
            pricingVersion: 2
        };

        if (couponData) {
            orderData.coupon = couponData;
        }

        const order = new Order(orderData);

        await order.save();

        // Descontar stock de productos (cantidades ya sumadas por producto) y uso del cupón
        // de forma atómica: no puede vender lo que otro pedido tiene apartado.
        const decrementedItems = [];
        try {
            for (const { product, quantity } of resolvedItems) {
                const updatedProduct = await Product.findOneAndUpdate(
                    { _id: product._id, quantity: { $gte: quantity } },
                    { $inc: { quantity: -quantity } },
                    { new: true }
                );

                if (!updatedProduct) {
                    const current = await Product.findById(product._id).select('quantity');
                    const rawAvailable = current ? Number(current.quantity) : 0;
                    const available = Number.isFinite(rawAvailable)
                        ? Math.max(0, Math.floor(rawAvailable))
                        : 0;
                    throw new PricingError(
                        `Stock insuficiente para ${product.name}. Disponible: ${available}`,
                        400,
                        'INSUFFICIENT_STOCK'
                    );
                }

                decrementedItems.push({ productId: product._id, quantity });
            }

            if (couponApplied) {
                const couponResult = await Coupon.updateOne(
                    {
                        _id: coupon._id,
                        $or: [
                            { usageLimit: null },
                            { usageLimit: { $exists: false } },
                            { $expr: { $lt: [{ $ifNull: ['$usedCount', 0] }, '$usageLimit'] } }
                        ]
                    },
                    {
                        $inc: { usedCount: 1 },
                        $addToSet: { countedOrderIds: order._id }
                    }
                );

                if (!couponResult.matchedCount) {
                    const freshCoupon = await Coupon.findById(coupon._id);
                    if (!freshCoupon) {
                        throw new PricingError('Cupón no encontrado', 400, 'COUPON_NOT_FOUND');
                    }
                    const validation = validateCoupon(freshCoupon);
                    if (validation.reason === 'exhausted') {
                        throw new PricingError(validation.message, 400, 'COUPON_EXHAUSTED');
                    }
                    throw new PricingError(
                        validation.message || 'No se ha podido aplicar el cupón',
                        400,
                        'COUPON_UNAVAILABLE'
                    );
                }
            }
        } catch (error) {
            for (const item of decrementedItems) {
                await Product.updateOne(
                    { _id: item.productId },
                    { $inc: { quantity: item.quantity } }
                ).catch(() => {});
            }
            await Order.deleteOne({ _id: order._id }).catch(() => {});
            throw error;
        }

        // Poblar información del pedido
        await order.populate('user', 'name email');
        await order.populate('items.product', 'name sku');

        // Enviar email de confirmación (sin bloquear la respuesta)
        if (process.env.RESEND_API_KEY) {
            const emailData = {
                orderNumber: order.orderNumber,
                products: order.items.map(item => ({
                    name: item.name,
                    quantity: item.quantity,
                    price: item.price
                })),
                totalPrice: order.totalPrice,
                itemsPrice: order.itemsPrice,
                discountAmount: order.discountAmount,
                shippingPrice: order.shippingPrice,
                taxPrice: order.taxPrice,
                pricingVersion: order.pricingVersion,
                shippingAddress: order.shippingAddress,
                paymentMethod: order.paymentMethod
            };
            
            sendEmail(orderConfirmationEmail(order.user.name, order.user.email, emailData))
                .catch(err => console.error('Error enviando email de confirmación:', err));
        }

        // Crear notificación para el usuario
        await Notification.create({
            user: req.user.id,
            type: 'order_status',
            title: '✅ Pedido confirmado',
            message: `Tu pedido ${order.orderNumber} ha sido creado correctamente. Total: ${order.totalPrice.toFixed(2)}€`,
            link: `/dashboard/user`,
            relatedOrder: order._id
        });

        res.status(201).json(order);
    } catch (error) {
        if (error instanceof PricingError) {
            return res.status(error.status).json({
                ...(error.code ? { code: error.code } : {}),
                msg: error.message
            });
        }
        console.error('Error al crear pedido:', error);
        res.status(500).json({ msg: 'Error del servidor' });
    }
});

// @route   GET /api/order/user
// @desc    Obtener pedidos del usuario autenticado
// @access  Private
router.get('/user', auth, async (req, res) => {
    try {
        const orders = await Order.find({ user: req.user.id })
            .populate('items.product', 'name images')
            .sort({ createdAt: -1 });

        res.json(orders);
    } catch (error) {
        console.error('Error al obtener pedidos:', error);
        res.status(500).json({ msg: 'Error del servidor' });
    }
});

// @route   GET /api/order/:id/invoice
// @desc    Descargar factura en PDF
// @access  Private
router.get('/:id/invoice', auth, async (req, res) => {
    try {
        const order = await Order.findById(req.params.id)
            .populate('user', 'name email');

        if (!order) {
            return res.status(404).json({ msg: 'Pedido no encontrado' });
        }

        // Verificar que el pedido pertenece al usuario o que es admin
        if (order.user._id.toString() !== req.user.id && req.user.role !== 1) {
            return res.status(403).json({ msg: 'No autorizado' });
        }

        if (rejectUnpaidCheckoutInvoice(order, res)) return;

        // Generar PDF
        const pdfBuffer = await generateInvoice(order);

        const fileName = order.invoiceNumber || order.orderNumber;
        res.set({
            'Content-Type': 'application/pdf',
            'Content-Disposition': `attachment; filename=factura-${fileName}.pdf`,
            'Content-Length': pdfBuffer.length
        });

        res.send(pdfBuffer);
    } catch (error) {
        console.error('Error al generar factura:', error);
        res.status(500).json({ msg: 'Error al generar factura' });
    }
});

// @route   POST /api/order/:id/send-invoice
// @desc    Enviar factura por email
// @access  Private
router.post('/:id/send-invoice', auth, async (req, res) => {
    try {
        const order = await Order.findById(req.params.id)
            .populate('user', 'name email');

        if (!order) {
            return res.status(404).json({ msg: 'Pedido no encontrado' });
        }

        // Verificar que el pedido pertenece al usuario o que es admin
        if (order.user._id.toString() !== req.user.id && req.user.role !== 1) {
            return res.status(403).json({ msg: 'No autorizado' });
        }

        if (rejectUnpaidCheckoutInvoice(order, res)) return;

        // Generar PDF
        const pdfBuffer = await generateInvoice(order);

        // Enviar email con adjunto
        const emailTemplate = invoiceEmail(order.user.name, order.user.email, order.orderNumber);
        const fileName = order.invoiceNumber || order.orderNumber;
        const result = await sendEmailWithAttachment(emailTemplate, {
            filename: `factura-${fileName}.pdf`,
            content: pdfBuffer
        });

        if (!result.success) {
            return res.status(500).json({ msg: 'Error al enviar email' });
        }

        res.json({ msg: 'Factura enviada por email correctamente' });
    } catch (error) {
        console.error('Error al enviar factura:', error);
        res.status(500).json({ msg: 'Error al enviar factura' });
    }
});

// @route   GET /api/order/:id
// @desc    Obtener detalle de un pedido
// @access  Private
router.get('/:id', auth, async (req, res) => {
    try {
        const order = await Order.findById(req.params.id)
            .populate('user', 'name email')
            .populate('items.product', 'name sku images');

        if (!order) {
            return res.status(404).json({ msg: 'Pedido no encontrado' });
        }

        // Verificar que el pedido pertenece al usuario o que es admin
        if (order.user._id.toString() !== req.user.id && req.user.role !== 1) {
            return res.status(403).json({ msg: 'No autorizado' });
        }

        res.json(order);
    } catch (error) {
        console.error('Error al obtener pedido:', error);
        if (error.kind === 'ObjectId') {
            return res.status(404).json({ msg: 'Pedido no encontrado' });
        }
        res.status(500).json({ msg: 'Error del servidor' });
    }
});

// @route   GET /api/order
// @desc    Obtener todos los pedidos (admin)
// @access  Private/Admin
router.get('/', [auth, adminAuth], async (req, res) => {
    try {
        const orders = await Order.find()
            .populate('user', 'name email')
            .populate('items.product', 'name sku')
            .sort({ createdAt: -1 });

        res.json(orders);
    } catch (error) {
        console.error('Error al obtener pedidos:', error);
        res.status(500).json({ msg: 'Error del servidor' });
    }
});

// @route   PUT /api/order/:id/status
// @desc    Actualizar estado del pedido (admin)
// @access  Private/Admin
router.put('/:id/status', [auth, adminAuth], async (req, res) => {
    try {
        const { orderStatus, trackingNumber } = req.body;

        const order = await Order.findById(req.params.id).populate('user', 'name email');

        if (!order) {
            return res.status(404).json({ msg: 'Pedido no encontrado' });
        }

        const oldStatus = order.orderStatus;

        if (orderStatus) {
            order.orderStatus = orderStatus;
            
            // Si se marca como entregado, guardar fecha
            if (orderStatus === 'entregado' && !order.deliveredAt) {
                order.deliveredAt = Date.now();
            }
        }

        if (trackingNumber) {
            order.trackingNumber = trackingNumber;
        }

        await order.save();

        // Enviar email de cambio de estado (si el estado cambió)
        if (orderStatus && oldStatus !== orderStatus) {
            // Email
            if (process.env.RESEND_API_KEY) {
                sendEmail(orderStatusEmail(
                    order.user.name,
                    order.user.email,
                    order.orderNumber,
                    oldStatus,
                    orderStatus
                )).catch(err => console.error('Error enviando email de estado:', err));
            }

            // Crear notificación
            const statusMessages = {
                'pendiente': '⏳ Tu pedido está pendiente',
                'confirmado': '✅ Tu pedido ha sido confirmado',
                'procesando': '📦 Tu pedido está siendo preparado',
                'enviado': '🚚 Tu pedido ha sido enviado',
                'entregado': '🎉 Tu pedido ha sido entregado',
                'cancelado': '❌ Tu pedido ha sido cancelado'
            };

            await Notification.create({
                user: order.user._id,
                type: 'order_status',
                title: statusMessages[orderStatus] || 'Actualización de pedido',
                message: `El estado de tu pedido ${order.orderNumber} ha cambiado a: ${orderStatus}${trackingNumber ? ` - Número de seguimiento: ${trackingNumber}` : ''}`,
                link: `/dashboard/user`,
                relatedOrder: order._id
            });
        }

        await order.populate('items.product', 'name sku');

        res.json(order);
    } catch (error) {
        console.error('Error al actualizar pedido:', error);
        if (error.kind === 'ObjectId') {
            return res.status(404).json({ msg: 'Pedido no encontrado' });
        }
        res.status(500).json({ msg: 'Error del servidor' });
    }
});

// @route   PUT /api/order/:id/payment
// @desc    Actualizar estado de pago (admin)
// @access  Private/Admin
router.put('/:id/payment', [auth, adminAuth], async (req, res) => {
    try {
        const { paymentStatus } = req.body;

        const order = await Order.findById(req.params.id);

        if (!order) {
            return res.status(404).json({ msg: 'Pedido no encontrado' });
        }

        order.paymentStatus = paymentStatus;
        await order.save();

        res.json(order);
    } catch (error) {
        console.error('Error al actualizar pago:', error);
        res.status(500).json({ msg: 'Error del servidor' });
    }
});

module.exports = router;
