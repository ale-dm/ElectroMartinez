const mongoose = require('mongoose');

// Registro de cada reembolso (de Stripe o hecho a mano en pedidos antiguos).
// El índice único por `refundId` hace idempotentes los avisos repetidos de Stripe.
const refundSchema = new mongoose.Schema({
    refundId: {
        type: String,
        required: true,
        unique: true
    },
    order: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Order',
        required: true,
        index: true
    },
    return: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Return'
    },
    amount: {
        type: Number,
        required: true,
        min: 0
    },
    status: {
        type: String,
        enum: ['pending', 'succeeded', 'failed', 'canceled'],
        default: 'pending'
    },
    purpose: {
        type: String,
        enum: ['return', 'order_cancel', 'external'],
        default: 'external'
    },
    stripePaymentIntentId: String
}, {
    timestamps: true
});

refundSchema.index({ order: 1, status: 1 });
refundSchema.index({ order: 1, purpose: 1, status: 1 });

module.exports = mongoose.model('Refund', refundSchema);
