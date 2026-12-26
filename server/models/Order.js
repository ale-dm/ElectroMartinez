const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema({
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
    },
    items: [{
        product: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Product',
            required: true
        },
        name: {
            type: String,
            required: true
        },
        quantity: {
            type: Number,
            required: true,
            min: 1
        },
        price: {
            type: Number,
            required: true,
            min: 0
        },
        image: String,
        // Solo en pedidos con Stripe Checkout: control de descuento de existencias al pagar.
        stockStatus: {
            type: String,
            enum: ['pending', 'done', 'insufficient']
        }
    }],
    shippingAddress: {
        fullName: {
            type: String,
            required: true
        },
        address: {
            type: String,
            required: true
        },
        city: {
            type: String,
            required: true
        },
        postalCode: {
            type: String,
            required: true
        },
        country: {
            type: String,
            required: true,
            default: 'España'
        },
        phone: {
            type: String,
            required: true
        },
        email: {
            type: String,
            required: true
        },
        notes: String
    },
    paymentMethod: {
        type: String,
        required: true,
        enum: ['transferencia', 'contrareembolso', 'tarjeta', 'stripe', 'paypal', 'revolut_pay', 'apple_pay', 'google_pay', 'card'],
        default: 'transferencia'
    },
    paymentStatus: {
        type: String,
        enum: ['pendiente', 'pagado', 'rechazado'],
        default: 'pendiente'
    },
    stripePaymentMethodId: {
        type: String,
        default: null
    },
    // 'legacy' (o ausente en pedidos antiguos) = flujo anterior.
    // 'stripe_checkout' = pedido pendiente creado antes de pagar; solo cuenta como venta si está pagado.
    paymentFlow: {
        type: String,
        enum: ['legacy', 'stripe_checkout'],
        default: 'legacy'
    },
    stripeCheckoutSessionId: {
        type: String
    },
    // Internos de la reserva de existencias y cupón: no salen en la API.
    stripeCheckoutClientSecret: {
        type: String,
        select: false
    },
    stripeCheckoutExpiresAt: {
        type: Date,
        select: false
    },
    reservationStatus: {
        type: String,
        enum: ['active', 'confirmed', 'released'],
        select: false
    },
    reservedUntil: {
        type: Date,
        select: false
    },
    // Marca de que la reserva de existencias y cupón ya quedó hecha en la base.
    reservationPreparedAt: {
        type: Date,
        select: false
    },
    stripePaymentIntentId: String,
    paidAt: Date,
    // Total reembolsado (en euros) de los reembolsos confirmados por Stripe o hechos a mano.
    refundedAmount: {
        type: Number,
        default: 0,
        min: 0
    },
    cancelledAt: Date,
    // Reclamo atómico para cancelar el pedido o reembolsar una devolución: evita operaciones a la vez.
    refundClaimedAt: {
        type: Date,
        select: false
    },
    refundClaimToken: {
        type: String,
        select: false
    },
    invoiceNumber: {
        type: String,
        unique: true,
        sparse: true
    },
    invoiceClaimedAt: Date,
    stockShortage: {
        type: Boolean,
        default: false
    },
    stockShortageItems: [{
        product: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Product'
        },
        name: String,
        requested: Number,
        available: Number
    }],
    confirmationEmailStatus: {
        type: String,
        enum: ['pending', 'claimed', 'sent', 'failed', 'skipped']
    },
    confirmationEmailClaimedAt: Date,
    confirmationEmailSentAt: Date,
    fulfilledAt: Date,
    coupon: {
        code: String,
        discount: Number,
        type: { type: String } // 'percentage' o 'fixed'
    },
    // 1 (o ausente) = pedidos antiguos: el IVA se sumaba al subtotal.
    // 2 = precios con IVA incluido; taxPrice es el IVA desglosado dentro del total.
    pricingVersion: {
        type: Number,
        default: 1
    },
    discountAmount: {
        type: Number,
        default: 0,
        min: 0
    },
    itemsPrice: {
        type: Number,
        required: true,
        min: 0
    },
    shippingPrice: {
        type: Number,
        required: true,
        default: 0,
        min: 0
    },
    taxPrice: {
        type: Number,
        required: true,
        default: 0,
        min: 0
    },
    totalPrice: {
        type: Number,
        required: true,
        min: 0
    },
    orderStatus: {
        type: String,
        enum: ['pendiente', 'confirmado', 'procesando', 'enviado', 'entregado', 'cancelado'],
        default: 'pendiente'
    },
    orderNumber: {
        type: String,
        unique: true
    },
    trackingNumber: String,
    deliveredAt: Date,
    notes: String
}, {
    timestamps: true
});

orderSchema.index({ stripeCheckoutSessionId: 1 }, { unique: true, sparse: true });
orderSchema.index({ paymentFlow: 1, paymentStatus: 1, reservationStatus: 1, reservedUntil: 1 });
// Como mucho una reserva activa por usuario. Los pedidos antiguos no tienen
// reservationStatus y quedan fuera del índice parcial.
orderSchema.index(
    { user: 1 },
    {
        unique: true,
        partialFilterExpression: {
            paymentFlow: 'stripe_checkout',
            paymentStatus: 'pendiente',
            reservationStatus: 'active'
        }
    }
);

// Generar número de orden antes de guardar
orderSchema.pre('save', async function() {
    if (!this.orderNumber) {
        // Formato: ORD-YYYYMMDD-XXXXX (ej: ORD-20260124-00001)
        const date = new Date();
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        const random = Math.floor(Math.random() * 90000) + 10000; // 5 dígitos
        this.orderNumber = `ORD-${year}${month}${day}-${random}`;
    }
});

module.exports = mongoose.model('Order', orderSchema);
