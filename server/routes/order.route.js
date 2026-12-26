const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const Notification = require('../models/Notification');
const auth = require('../middleware/auth');
const optionalAuth = require('../middleware/optionalAuth');
const adminAuth = require('../middleware/adminAuth');
const { sendEmail, sendEmailWithAttachment, orderStatusEmail, invoiceEmail } = require('../services/emailService');
const { generateInvoice } = require('../services/pdfService');
const {
    PricingError,
    resolveCartQuote
} = require('../services/pricingService');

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

const findOwnReservation = async (userId) => {
    if (!userId) return null;

    const order = await Order.findOne({
        user: userId,
        paymentFlow: 'stripe_checkout',
        paymentStatus: 'pendiente',
        reservationStatus: 'active',
        reservationPreparedAt: { $exists: true }
    })
        .sort({ createdAt: -1 })
        .select('items coupon');

    if (!order) return null;

    return {
        items: order.items,
        couponCode: order.coupon && order.coupon.code
    };
};

// @route   POST /api/order/quote
// @desc    Calcular el desglose de precios, descuentos, IVA y total desde la base de datos.
//          Con sesión válida cuenta como disponibles las existencias y el cupón que ese
//          usuario ya tiene apartados en su pedido pendiente (nunca se fía del cuerpo).
// @access  Public (sesión opcional)
router.post('/quote', optionalAuth, async (req, res) => {
    try {
        const { items, couponCode } = req.body || {};
        const ownReservation = await findOwnReservation(req.user && req.user.id);
        const { breakdown } = await resolveCartQuote({ items, couponCode, ownReservation });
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
