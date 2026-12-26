const Product = require('../models/Product');
const Coupon = require('../models/Coupon');
const Order = require('../models/Order');
const { PricingError, normalizeCouponCode, validateCoupon } = require('./pricingService');

// La sesión de Stripe caduca como pronto a los 30 minutos. Se deja margen con la creación
// y la reserva se mantiene un poco más allá de la caducidad de la sesión.
const CHECKOUT_SESSION_TTL_SECONDS = 35 * 60;
const RESERVATION_TTL_MS = 40 * 60 * 1000;

const buildCheckoutSessionExpiresAt = (now = Date.now()) => (
    Math.floor(now / 1000) + CHECKOUT_SESSION_TTL_SECONDS
);

const buildCheckoutSessionExpiresAtDate = (now = Date.now()) => (
    new Date(now + CHECKOUT_SESSION_TTL_SECONDS * 1000)
);

const buildReservedUntil = (now = Date.now()) => new Date(now + RESERVATION_TTL_MS);

const hasOrderId = (list, orderId) => (
    Array.isArray(list) && list.some((id) => String(id) === String(orderId))
);

const orderProductId = (item) => (
    item && item.product && item.product._id ? item.product._id : item && item.product
);

const orderProductQuantities = (order) => {
    const quantities = new Map();
    for (const item of order.items || []) {
        const productId = orderProductId(item);
        const quantity = Number(item.quantity);
        if (!productId || !Number.isFinite(quantity) || quantity <= 0) continue;
        const key = String(productId);
        const entry = quantities.get(key) || { productId, quantity: 0, name: item.name || '' };
        entry.quantity += quantity;
        if (!entry.name && item.name) entry.name = item.name;
        quantities.set(key, entry);
    }
    return quantities;
};

// Aparta existencias y un uso del cupón de forma atómica por documento.
// La cantidad del producto ya incluye lo apartado (se resta al reservar) y usedCount
// ya incluye el uso apartado; el marcador del pedido hace idempotente cada reintento.
const reserveOrderReservation = async (order) => {
    const orderId = order._id;

    try {
        for (const { productId, quantity, name: itemName } of orderProductQuantities(order).values()) {
            const updated = await Product.findOneAndUpdate(
                {
                    _id: productId,
                    quantity: { $gte: quantity },
                    reservedOrderIds: { $ne: orderId }
                },
                {
                    $inc: { quantity: -quantity },
                    $addToSet: { reservedOrderIds: orderId }
                },
                { new: true }
            );

            if (updated) continue;

            const existing = await Product.findById(productId)
                .select('+reservedOrderIds name quantity');
            if (existing && hasOrderId(existing.reservedOrderIds, orderId)) continue;

            const rawAvailable = existing ? Number(existing.quantity) : 0;
            const available = Number.isFinite(rawAvailable)
                ? Math.max(0, Math.floor(rawAvailable))
                : 0;
            const name = (existing && existing.name) || itemName;
            throw new PricingError(
                `Stock insuficiente para ${name}. Disponible: ${available}`,
                400,
                'INSUFFICIENT_STOCK'
            );
        }

        if (order.coupon && order.coupon.code) {
            const code = normalizeCouponCode(order.coupon.code);
            if (code) {
                const coupon = await Coupon.findOne({ code }).select('+reservedOrderIds');
                if (!coupon) {
                    throw new PricingError('Cupón no encontrado', 400, 'COUPON_NOT_FOUND');
                }

                if (!hasOrderId(coupon.reservedOrderIds, orderId)) {
                    const now = new Date();
                    const result = await Coupon.updateOne(
                        {
                            _id: coupon._id,
                            isActive: true,
                            expiryDate: { $gte: now },
                            reservedOrderIds: { $ne: orderId },
                            $or: [
                                { usageLimit: null },
                                { usageLimit: { $exists: false } },
                                { $expr: { $lt: [{ $ifNull: ['$usedCount', 0] }, '$usageLimit'] } }
                            ]
                        },
                        {
                            $inc: { usedCount: 1 },
                            $addToSet: { reservedOrderIds: orderId }
                        }
                    );

                    if (!result.matchedCount) {
                        const fresh = await Coupon.findById(coupon._id).select('+reservedOrderIds');
                        if (fresh && hasOrderId(fresh.reservedOrderIds, orderId)) {
                            // Otro intento del mismo pedido ya lo apartó.
                        } else if (!fresh) {
                            throw new PricingError('Cupón no encontrado', 400, 'COUPON_NOT_FOUND');
                        } else {
                            const validation = validateCoupon(fresh, now);
                            if (validation.reason === 'exhausted') {
                                throw new PricingError(validation.message, 400, 'COUPON_EXHAUSTED');
                            }
                            if (validation.reason === 'expired') {
                                throw new PricingError(validation.message, 400, 'COUPON_EXPIRED');
                            }
                            if (validation.reason === 'inactive') {
                                throw new PricingError(validation.message, 400, 'COUPON_INACTIVE');
                            }
                            throw new PricingError(
                                validation.message || 'No se ha podido aplicar el cupón',
                                400,
                                'COUPON_UNAVAILABLE'
                            );
                        }
                    }
                }
            }
        }
    } catch (error) {
        // Deshace lo que se hubiera apartado antes de fallar; si el propio deshacer falla,
        // el pedido se queda activo para que la limpieza lo reintente.
        try {
            await releaseOrderReservation(order);
        } catch (releaseError) {
            error.rollbackFailed = true;
            console.error(
                'Error al deshacer la reserva del pedido:',
                releaseError && releaseError.name ? releaseError.name : 'error'
            );
        }
        throw error;
    }
};

// Libera lo apartado por un pedido. Cada actualización solo actúa si el marcador del pedido
// sigue en el documento, así que repetirla no repone dos veces.
const releaseOrderReservation = async (orderOrId) => {
    const order = typeof orderOrId === 'string' || orderOrId instanceof require('mongoose').Types.ObjectId
        ? await Order.findById(orderOrId)
        : orderOrId;

    if (!order || !order._id) return;
    const orderId = order._id;

    for (const { productId, quantity } of orderProductQuantities(order).values()) {
        await Product.updateOne(
            { _id: productId, reservedOrderIds: orderId },
            {
                $inc: { quantity },
                $pull: { reservedOrderIds: orderId }
            }
        );
    }

    if (order.coupon && order.coupon.code) {
        const code = normalizeCouponCode(order.coupon.code);
        if (code) {
            await Coupon.updateOne(
                { code, reservedOrderIds: orderId },
                {
                    $inc: { usedCount: -1 },
                    $pull: { reservedOrderIds: orderId }
                }
            );
        }
    }
};

const markOrderReservationReleased = async (orderId) => {
    const rejected = await Order.updateOne(
        { _id: orderId, paymentStatus: 'pendiente' },
        { $set: { paymentStatus: 'rechazado', reservationStatus: 'released' } }
    );
    if (rejected.matchedCount) return;

    // El estado de pago ya no era pendiente (por ejemplo, un intento anterior
    // lo dejó rechazado): se marca la reserva como liberada sin tocar un pedido pagado.
    await Order.updateOne(
        { _id: orderId, paymentStatus: { $ne: 'pagado' } },
        { $set: { reservationStatus: 'released' } }
    );
};

module.exports = {
    CHECKOUT_SESSION_TTL_SECONDS,
    RESERVATION_TTL_MS,
    buildCheckoutSessionExpiresAt,
    buildCheckoutSessionExpiresAtDate,
    buildReservedUntil,
    reserveOrderReservation,
    releaseOrderReservation,
    markOrderReservationReleased
};
