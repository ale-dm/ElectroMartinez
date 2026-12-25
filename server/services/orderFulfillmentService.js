const Order = require('../models/Order');
const Product = require('../models/Product');
const Coupon = require('../models/Coupon');
const User = require('../models/User');
const emailService = require('./emailService');
const { nextInvoiceNumber } = require('./invoiceService');

const STALE_CLAIM_MS = 60 * 1000;

const hasNoInvoiceNumber = {
    $or: [
        { invoiceNumber: { $exists: false } },
        { invoiceNumber: null },
        { invoiceNumber: '' }
    ]
};

const ensureInvoiceNumber = async (order) => {
    if (order.invoiceNumber) return order.invoiceNumber;

    const staleBefore = new Date(Date.now() - STALE_CLAIM_MS);
    const claimed = await Order.findOneAndUpdate(
        {
            _id: order._id,
            paymentStatus: 'pagado',
            $and: [
                hasNoInvoiceNumber,
                {
                    $or: [
                        { invoiceClaimedAt: { $exists: false } },
                        { invoiceClaimedAt: null },
                        { invoiceClaimedAt: { $lt: staleBefore } }
                    ]
                }
            ]
        },
        { $set: { invoiceClaimedAt: new Date() } },
        { new: true }
    );

    // Otro aviso de la misma sesión ya está asignando la factura o se le asignó justo antes.
    if (!claimed) {
        const current = await Order.findById(order._id).select('invoiceNumber');
        return current ? current.invoiceNumber : null;
    }

    try {
        const invoiceNumber = await nextInvoiceNumber();
        await Order.findOneAndUpdate(
            {
                _id: order._id,
                paymentStatus: 'pagado',
                ...hasNoInvoiceNumber
            },
            {
                $set: { invoiceNumber },
                $unset: { invoiceClaimedAt: 1 }
            },
            { new: true }
        );
        const updated = await Order.findById(order._id).select('invoiceNumber');
        return updated ? updated.invoiceNumber : null;
    } catch (error) {
        await Order.updateOne(
            { _id: order._id, ...hasNoInvoiceNumber },
            { $unset: { invoiceClaimedAt: 1 } }
        ).catch(() => {});
        throw error;
    }
};

const releaseStockClaim = async (orderId, productId) => {
    try {
        await Order.updateOne(
            {
                _id: orderId,
                items: { $elemMatch: { product: productId, stockStatus: 'claimed' } }
            },
            {
                $set: { 'items.$.stockStatus': 'pending' },
                $unset: { 'items.$.stockClaimedAt': 1 }
            }
        );
    } catch (error) {
        // Si tampoco se puede liberar, el siguiente aviso lo reintentará cuando caduque la reserva.
    }
};

const adjustStockForOrder = async (orderId) => {
    const staleBefore = new Date(Date.now() - STALE_CLAIM_MS);
    // Si un proceso anterior murió dejando una reserva a medias, se libera para que el reintento la complete.
    await Order.updateOne(
        { _id: orderId, paymentStatus: 'pagado' },
        { $set: { 'items.$[stale].stockStatus': 'pending' } },
        { arrayFilters: [{ 'stale.stockStatus': 'claimed', 'stale.stockClaimedAt': { $lt: staleBefore } }] }
    );

    const order = await Order.findById(orderId);
    if (!order || order.paymentStatus !== 'pagado') return;

    for (const item of order.items) {
        if (item.stockStatus === 'done' || item.stockStatus === 'insufficient') continue;

        const claimed = await Order.findOneAndUpdate(
            {
                _id: orderId,
                items: {
                    $elemMatch: {
                        product: item.product,
                        stockStatus: { $nin: ['done', 'insufficient', 'claimed'] }
                    }
                }
            },
            {
                $set: {
                    'items.$.stockStatus': 'claimed',
                    'items.$.stockClaimedAt': new Date()
                }
            },
            { new: true }
        );

        // Otro aviso ya lo está procesando o ya lo terminó.
        if (!claimed) continue;

        try {
            const updatedProduct = await Product.findOneAndUpdate(
                { _id: item.product, quantity: { $gte: item.quantity } },
                { $inc: { quantity: -item.quantity } },
                { new: true }
            );

            if (updatedProduct) {
                await Order.updateOne(
                    { _id: orderId, items: { $elemMatch: { product: item.product } } },
                    {
                        $set: { 'items.$.stockStatus': 'done' },
                        $unset: { 'items.$.stockClaimedAt': 1 }
                    }
                );
            } else {
                const product = await Product.findById(item.product).select('quantity');
                const rawAvailable = product ? Number(product.quantity) : 0;
                const available = Number.isFinite(rawAvailable)
                    ? Math.max(0, Math.floor(rawAvailable))
                    : 0;

                await Order.updateOne(
                    { _id: orderId, items: { $elemMatch: { product: item.product } } },
                    {
                        $set: { 'items.$.stockStatus': 'insufficient' },
                        $unset: { 'items.$.stockClaimedAt': 1 }
                    }
                );
                await Order.updateOne(
                    { _id: orderId },
                    {
                        $set: { stockShortage: true },
                        $addToSet: {
                            stockShortageItems: {
                                product: item.product,
                                name: item.name,
                                requested: item.quantity,
                                available
                            }
                        }
                    }
                );
            }
        } catch (error) {
            await releaseStockClaim(orderId, item.product);
            throw error;
        }
    }
};

const countCouponUse = async (order) => {
    if (!order.coupon || !order.coupon.code) return;

    const code = String(order.coupon.code).trim().toUpperCase();
    if (!code) return;

    // Atómico: solo suma si este pedido no estaba ya en la lista de pedidos contados.
    await Coupon.updateOne(
        { code, countedOrderIds: { $ne: order._id } },
        {
            $inc: { usedCount: 1 },
            $addToSet: { countedOrderIds: order._id }
        }
    );
};

const sendConfirmationEmailOnce = async (orderId) => {
    const staleBefore = new Date(Date.now() - STALE_CLAIM_MS);
    // Un envío que se quedó "claimed" por un fallo anterior puede reintentarse.
    await Order.updateOne(
        {
            _id: orderId,
            paymentStatus: 'pagado',
            confirmationEmailStatus: 'claimed',
            confirmationEmailClaimedAt: { $lt: staleBefore }
        },
        {
            $set: { confirmationEmailStatus: 'failed' },
            $unset: { confirmationEmailClaimedAt: 1 }
        }
    );

    const claimed = await Order.findOneAndUpdate(
        {
            _id: orderId,
            paymentStatus: 'pagado',
            $or: [
                { confirmationEmailStatus: { $exists: false } },
                { confirmationEmailStatus: null },
                { confirmationEmailStatus: { $in: ['pending', 'failed'] } }
            ]
        },
        {
            $set: {
                confirmationEmailStatus: 'claimed',
                confirmationEmailClaimedAt: new Date()
            }
        },
        { new: true }
    );

    if (!claimed) return;

    try {
        const user = await User.findById(claimed.user).select('name email');
        const recipientName = (user && user.name) || claimed.shippingAddress?.fullName || 'Cliente';
        const recipientEmail = (user && user.email) || claimed.shippingAddress?.email;

        if (!recipientEmail) {
            await Order.updateOne(
                { _id: orderId },
                { $set: { confirmationEmailStatus: 'failed' }, $unset: { confirmationEmailClaimedAt: 1 } }
            );
            return;
        }

        const emailData = {
            orderNumber: claimed.orderNumber,
            products: claimed.items.map((item) => ({
                name: item.name,
                quantity: item.quantity,
                price: item.price
            })),
            totalPrice: claimed.totalPrice,
            itemsPrice: claimed.itemsPrice,
            discountAmount: claimed.discountAmount,
            shippingPrice: claimed.shippingPrice,
            taxPrice: claimed.taxPrice,
            pricingVersion: claimed.pricingVersion,
            shippingAddress: claimed.shippingAddress,
            paymentMethod: claimed.paymentMethod
        };

        const email = emailService.orderConfirmationEmail(recipientName, recipientEmail, emailData);
        const result = await emailService.sendEmail(email);

        if (result && result.success) {
            await Order.updateOne(
                { _id: orderId },
                {
                    $set: {
                        confirmationEmailStatus: 'sent',
                        confirmationEmailSentAt: new Date()
                    },
                    $unset: { confirmationEmailClaimedAt: 1 }
                }
            );
        } else {
            await Order.updateOne(
                { _id: orderId },
                { $set: { confirmationEmailStatus: 'failed' }, $unset: { confirmationEmailClaimedAt: 1 } }
            );
        }
    } catch (error) {
        await Order.updateOne(
            { _id: orderId },
            { $set: { confirmationEmailStatus: 'failed' }, $unset: { confirmationEmailClaimedAt: 1 } }
        );
        // Un fallo del correo no debe romper el aviso de pago ni repetir el correo al reintentar.
        console.error(
            'Error enviando el correo de confirmación del pedido:',
            orderId.toString(),
            error && error.name ? error.name : 'error'
        );
    }
};

const fulfillPaidOrder = async (orderId) => {
    const order = await Order.findById(orderId);
    if (!order || order.paymentStatus !== 'pagado') return null;

    await ensureInvoiceNumber(order);
    await adjustStockForOrder(orderId);
    await countCouponUse(order);
    await sendConfirmationEmailOnce(orderId);

    return Order.findOneAndUpdate(
        { _id: orderId, paymentStatus: 'pagado' },
        { $set: { fulfilledAt: new Date() } },
        { new: true }
    );
};

module.exports = {
    fulfillPaidOrder,
    ensureInvoiceNumber,
    adjustStockForOrder,
    countCouponUse,
    sendConfirmationEmailOnce
};
