const mongoose = require('mongoose');
const {
    validateCoupon,
    calculateCouponDiscount,
    validateCouponDiscountValue,
    toCents,
    fromCents
} = require('../services/pricingService');

const couponSchema = new mongoose.Schema({
    code: {
        type: String,
        required: [true, 'El código del cupón es obligatorio'],
        unique: true,
        uppercase: true,
        trim: true,
        minlength: [3, 'El código debe tener al menos 3 caracteres'],
        maxlength: [20, 'El código no puede exceder 20 caracteres']
    },
    discount: {
        type: Number,
        required: [true, 'El descuento es obligatorio'],
        min: [0, 'El descuento no puede ser negativo'],
        validate: {
            validator: function (value) {
                return validateCouponDiscountValue(this.type || 'percentage', value).valid;
            },
            message: function (props) {
                const result = validateCouponDiscountValue(this.type || 'percentage', props.value);
                return result.message || 'El descuento no es válido';
            }
        }
    },
    type: {
        type: String,
        enum: ['percentage', 'fixed'],
        default: 'percentage',
        required: true
    },
    minPurchase: {
        type: Number,
        default: 0,
        min: [0, 'La compra mínima no puede ser negativa']
    },
    maxDiscount: {
        type: Number,
        default: null,
        min: [0, 'El descuento máximo no puede ser negativo']
    },
    expiryDate: {
        type: Date,
        required: [true, 'La fecha de expiración es obligatoria']
    },
    usageLimit: {
        type: Number,
        default: null,
        min: [1, 'El límite de uso debe ser al menos 1']
    },
    usedCount: {
        type: Number,
        default: 0,
        min: [0, 'El contador de uso no puede ser negativo']
    },
    // Pedidos ya contados en usedCount: evita sumar dos veces el mismo pedido.
    countedOrderIds: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Order'
    }],
    // Pedidos que tienen apartado un uso del cupón mientras pagan (ya sumado en usedCount).
    // No debe salir en las respuestas de la API.
    reservedOrderIds: {
        type: [{
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Order'
        }],
        select: false,
        default: undefined
    },
    isActive: {
        type: Boolean,
        default: true
    },
    description: {
        type: String,
        trim: true,
        maxlength: [200, 'La descripción no puede exceder 200 caracteres']
    },
    applicableCategories: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Category'
    }],
    applicableBrands: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Brand'
    }],
    excludedProducts: [{
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Product'
    }],
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    }
}, {
    timestamps: true
});

// Índices para optimizar búsquedas
couponSchema.index({ isActive: 1, expiryDate: 1 });

// Método para verificar si el cupón es válido
couponSchema.methods.isValid = function() {
    const validation = validateCoupon(this);
    return { valid: validation.valid, message: validation.message };
};

// Método para calcular el descuento (los importes se calculan en céntimos enteros)
couponSchema.methods.calculateDiscount = function(subtotal) {
    const result = calculateCouponDiscount(this, toCents(subtotal) || 0);
    return {
        applicable: result.applicable,
        discount: fromCents(result.discountCents),
        message: result.message
    };
};

module.exports = mongoose.model('Coupon', couponSchema);
