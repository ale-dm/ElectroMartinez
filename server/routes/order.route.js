const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const Notification = require('../models/Notification');
const auth = require('../middleware/auth');
const optionalAuth = require('../middleware/optionalAuth');
const adminAuth = require('../middleware/adminAuth');
const { sendEmail, sendEmailWithAttachment, orderStatusEmail, invoiceEmail } = require('../services/emailService');
const { generateInvoice } = require('../services/pdfService');
const { OrderCancelError, cancelOrder } = require('../services/orderCancellationService');
const { STALE_CLAIM_MS, getOrderRefundPanelInfo } = require('../services/refundService');
const Refund = require('../models/Refund');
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

        const refundInfo = await getOrderRefundPanelInfo(order._id);
        res.json({ ...order.toObject(), ...refundInfo });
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

        const infos = await Promise.all(
            orders.map((order) => getOrderRefundPanelInfo(order._id))
        );
        res.json(orders.map((order, index) => ({
            ...order.toObject(),
            ...infos[index]
        })));
    } catch (error) {
        console.error('Error al obtener pedidos:', error);
        res.status(500).json({ msg: 'Error del servidor' });
    }
});

const statusMessages = {
    'pendiente': 'Tu pedido está pendiente',
    'confirmado': 'Tu pedido ha sido confirmado',
    'procesando': 'Tu pedido está siendo preparado',
    'enviado': 'Tu pedido ha sido enviado',
    'entregado': 'Tu pedido ha sido entregado',
    'cancelado': 'Tu pedido ha sido cancelado'
};

const sendOrderStatusNotifications = async (order, oldStatus, newStatus, trackingNumber) => {
    if (!newStatus || oldStatus === newStatus || !order.user) return;
    if (process.env.RESEND_API_KEY) {
        sendEmail(orderStatusEmail(
            order.user.name,
            order.user.email,
            order.orderNumber,
            oldStatus,
            newStatus
        )).catch(err => console.error('Error enviando email de estado:', err));
    }

    await Notification.create({
        user: order.user._id,
        type: 'order_status',
        title: statusMessages[newStatus] || 'Actualización de pedido',
        message: `El estado de tu pedido ${order.orderNumber} ha cambiado a: ${newStatus}${trackingNumber ? ` - Número de seguimiento: ${trackingNumber}` : ''}`,
        link: `/dashboard/user`,
        relatedOrder: order._id
    });
};

// @route   PUT /api/order/:id/status
// @desc    Actualizar estado del pedido (admin)
// @access  Private/Admin
router.put('/:id/status', [auth, adminAuth], async (req, res) => {
    try {
        const { orderStatus, trackingNumber } = req.body || {};

        if (
            (orderStatus !== undefined && orderStatus !== null && typeof orderStatus !== 'string') ||
            (trackingNumber !== undefined && trackingNumber !== null && typeof trackingNumber !== 'string')
        ) {
            return res.status(400).json({ msg: 'Datos del pedido no válidos' });
        }

        if (orderStatus === 'cancelado') {
            try {
                const result = await cancelOrder(req.params.id);
                const order = result.order;

                if (!order) {
                    return res.status(404).json({ msg: 'Pedido no encontrado' });
                }

                const body = order.toObject ? order.toObject() : { ...order };
                if (result.manualRefund) {
                    body.manualRefund = true;
                    body.warning = result.warning;
                }
                if (result.refundPending) {
                    body.refundPending = true;
                    body.warning = 'El reembolso está pendiente de confirmación en Stripe. El pedido se cancelará cuando se confirme.';
                }
                if (result.warning && !body.warning) body.warning = result.warning;

                return res.json(body);
            } catch (error) {
                if (error instanceof OrderCancelError) {
                    return res.status(error.status).json({
                        ...(error.code ? { code: error.code } : {}),
                        msg: error.message
                    });
                }
                if (error.kind === 'ObjectId' || error.name === 'CastError') {
                    return res.status(404).json({ msg: 'Pedido no encontrado' });
                }
                throw error;
            }
        }

        const order = await Order.findById(req.params.id)
            .populate('user', 'name email')
            .select('+refundClaimedAt +refundClaimToken');

        if (!order) {
            return res.status(404).json({ msg: 'Pedido no encontrado' });
        }

        const oldStatus = order.orderStatus;

        if (oldStatus === 'cancelado' && orderStatus && orderStatus !== 'cancelado') {
            return res.status(409).json({
                code: 'ORDER_CANCELLED',
                msg: 'Un pedido cancelado no se puede reactivar'
            });
        }

        const claimedAt = order.refundClaimedAt
            ? new Date(order.refundClaimedAt).getTime()
            : 0;
        if (claimedAt && Date.now() - claimedAt < STALE_CLAIM_MS) {
            return res.status(409).json({
                code: 'ORDER_IN_PROGRESS',
                msg: 'Hay otra operación en curso para este pedido. Inténtalo de nuevo.'
            });
        }

        const pendingRefund = await Refund.exists({
            order: order._id,
            status: 'pending'
        });
        if (pendingRefund) {
            return res.status(409).json({
                code: 'REFUND_PENDING',
                msg: 'Hay un reembolso pendiente de confirmar en Stripe. Inténtalo cuando termine.'
            });
        }

        const now = new Date();
        const setFields = {};
        if (orderStatus) {
            setFields.orderStatus = orderStatus;
            if (orderStatus === 'entregado' && !order.deliveredAt) {
                setFields.deliveredAt = now;
            }
        }
        if (trackingNumber) {
            setFields.trackingNumber = trackingNumber;
        }

        const staleBefore = new Date(Date.now() - STALE_CLAIM_MS);
        const updated = await Order.findOneAndUpdate(
            {
                _id: order._id,
                orderStatus: oldStatus,
                $or: [
                    { refundClaimedAt: { $exists: false } },
                    { refundClaimedAt: null },
                    { refundClaimedAt: { $lt: staleBefore } }
                ]
            },
            { $set: setFields },
            { new: true }
        );

        if (!updated) {
            const fresh = await Order.findById(order._id).select('orderStatus +refundClaimedAt');
            if (!fresh) {
                return res.status(404).json({ msg: 'Pedido no encontrado' });
            }
            if (fresh.orderStatus === 'cancelado') {
                return res.status(409).json({
                    code: 'ORDER_CANCELLED',
                    msg: 'Un pedido cancelado no se puede reactivar'
                });
            }
            const freshClaimedAt = fresh.refundClaimedAt
                ? new Date(fresh.refundClaimedAt).getTime()
                : 0;
            if (freshClaimedAt && Date.now() - freshClaimedAt < STALE_CLAIM_MS) {
                return res.status(409).json({
                    code: 'ORDER_IN_PROGRESS',
                    msg: 'Hay otra operación en curso para este pedido. Inténtalo de nuevo.'
                });
            }
            return res.status(409).json({
                code: 'ORDER_CHANGED',
                msg: 'El pedido ha cambiado. Inténtalo de nuevo.'
            });
        }

        const finalOrder = await Order.findById(order._id)
            .populate('user', 'name email')
            .populate('items.product', 'name sku');

        // Enviar email de cambio de estado (si el estado cambió)
        if (orderStatus && oldStatus !== orderStatus) {
            await sendOrderStatusNotifications(finalOrder, oldStatus, orderStatus, trackingNumber);
        }

        res.json(finalOrder);
    } catch (error) {
        console.error('Error al actualizar pedido:', error);
        if (error.kind === 'ObjectId') {
            return res.status(404).json({ msg: 'Pedido no encontrado' });
        }
        res.status(500).json({ msg: 'Error del servidor' });
    }
});

module.exports = router;
