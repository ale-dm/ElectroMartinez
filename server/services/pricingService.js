// Cálculo único de precios, descuentos, cupones e IVA.
// Todos los importes se calculan en céntimos enteros; los precios ya llevan el IVA incluido.

const VAT_RATE_PERCENT = 21;
const STRIPE_MINIMUM_CENTS = 50; // Mínimo de Stripe para EUR: 0,50 €

class PricingError extends Error {
    constructor(message, status = 400, code = null) {
        super(message);
        this.name = 'PricingError';
        this.status = status;
        this.code = code;
    }
}

const toCents = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    if (!Number.isFinite(n)) return null;
    return Math.round(n * 100);
};

const fromCents = (cents) => {
    const n = Number(cents);
    if (!Number.isFinite(n)) return 0;
    return Math.round(n) / 100;
};

const toDate = (value) => {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
};

const isDiscountActive = (product, now = new Date()) => {
    const discount = product && product.discount;
    if (!discount || discount.active !== true) return false;

    const percentage = Number(discount.percentage);
    if (!Number.isFinite(percentage) || percentage <= 0) return false;

    const current = now instanceof Date ? now : new Date(now);
    const startDate = toDate(discount.startDate);
    const endDate = toDate(discount.endDate);

    if (startDate && current < startDate) return false;
    if (endDate && current > endDate) return false;

    return true;
};

const getProductPricing = (product, now = new Date()) => {
    const basePriceCents = product ? toCents(product.price) : null;

    if (basePriceCents === null || basePriceCents < 0) {
        return {
            isOnSale: false,
            discountPercentage: 0,
            originalPrice: null,
            finalPrice: product ? product.price : null,
            basePriceCents: null,
            unitPriceCents: null
        };
    }

    const active = isDiscountActive(product, now);
    const percentage = active
        ? Math.min(100, Math.max(0, Number(product.discount.percentage)))
        : 0;
    const isOnSale = active && percentage > 0;
    const unitPriceCents = isOnSale
        ? Math.round((basePriceCents * (100 - percentage)) / 100)
        : basePriceCents;

    return {
        isOnSale,
        discountPercentage: isOnSale ? percentage : 0,
        originalPrice: fromCents(basePriceCents),
        finalPrice: fromCents(unitPriceCents),
        basePriceCents,
        unitPriceCents
    };
};

const getProductUnitPriceCents = (product, now = new Date()) => {
    return getProductPricing(product, now).unitPriceCents;
};

// Deja en el producto el precio efectivo en este momento (para fichas, listados y buscador).
const applyProductPricing = (product, now = new Date()) => {
    if (!product || typeof product !== 'object') return product;
    const pricing = getProductPricing(product, now);
    product.isOnSale = pricing.isOnSale;
    product.finalPrice = pricing.finalPrice;
    return product;
};

const validateCoupon = (coupon, now = new Date()) => {
    if (!coupon) {
        return { valid: false, reason: 'not_found', message: 'Cupón no encontrado' };
    }
    if (!coupon.isActive) {
        return { valid: false, reason: 'inactive', message: 'Este cupón no está disponible' };
    }

    const current = now instanceof Date ? now : new Date(now);
    const expiryDate = toDate(coupon.expiryDate);
    if (expiryDate && expiryDate < current) {
        return { valid: false, reason: 'expired', message: 'Este cupón ha expirado' };
    }

    if (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) {
        return { valid: false, reason: 'exhausted', message: 'Este cupón ha alcanzado su límite de uso' };
    }

    return { valid: true, reason: null, message: 'Cupón válido' };
};

const calculateCouponDiscount = (coupon, subtotalCents, now = new Date()) => {
    const validation = validateCoupon(coupon, now);
    const baseResult = {
        code: coupon ? coupon.code : null,
        type: coupon ? coupon.type : null,
        discount: coupon ? coupon.discount : null
    };

    if (!validation.valid) {
        return {
            ...baseResult,
            applicable: false,
            discountCents: 0,
            reason: validation.reason,
            message: validation.message
        };
    }

    const subtotal = Math.max(0, Number.isFinite(subtotalCents) ? Math.round(subtotalCents) : 0);
    const minPurchaseCents = Math.max(0, toCents(coupon.minPurchase || 0) || 0);

    if (subtotal < minPurchaseCents) {
        return {
            ...baseResult,
            applicable: false,
            discountCents: 0,
            reason: 'min_purchase',
            message: `Compra mínima requerida: ${fromCents(minPurchaseCents).toFixed(2)}€`
        };
    }

    let discountCents = 0;

    if (coupon.type === 'percentage') {
        const percentage = Math.max(0, Number(coupon.discount) || 0);
        const percentageHundredths = Math.round(percentage * 100);
        discountCents = Math.round((subtotal * percentageHundredths) / 10000);

        if (coupon.maxDiscount !== null && coupon.maxDiscount !== undefined) {
            const maxDiscountCents = Math.max(0, toCents(coupon.maxDiscount) || 0);
            if (discountCents > maxDiscountCents) {
                discountCents = maxDiscountCents;
            }
        }
    } else {
        discountCents = Math.max(0, toCents(coupon.discount) || 0);
    }

    if (discountCents > subtotal) discountCents = subtotal;
    if (discountCents < 0) discountCents = 0;

    return {
        ...baseResult,
        applicable: true,
        discountCents,
        reason: null,
        message: `Cupón aplicado: -${fromCents(discountCents).toFixed(2)}€`
    };
};

const normalizeCouponCode = (couponCode) => {
    if (typeof couponCode !== 'string') return null;
    const trimmed = couponCode.trim();
    return trimmed ? trimmed.toUpperCase() : null;
};

// Valida el descuento de un cupón según su tipo (se usa en la ruta y en el modelo).
// Porcentaje: mayor que 0, hasta 100 y como máximo dos decimales. Fijo: no negativo.
const validateCouponDiscountValue = (type, discount) => {
    if (discount === null || discount === undefined || discount === '') {
        return { valid: false, message: 'El descuento es obligatorio' };
    }
    if (typeof discount === 'boolean' || typeof discount === 'object') {
        return { valid: false, message: 'El descuento debe ser un número válido' };
    }
    const value = typeof discount === 'string' ? Number(discount.trim()) : discount;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { valid: false, message: 'El descuento debe ser un número válido' };
    }

    if (type === 'percentage') {
        if (value <= 0) {
            return { valid: false, message: 'El porcentaje debe ser mayor que 0' };
        }
        if (value > 100) {
            return { valid: false, message: 'El porcentaje no puede ser mayor que 100' };
        }
        const scaled = value * 100;
        if (Math.abs(scaled - Math.round(scaled)) > 1e-8) {
            return { valid: false, message: 'El porcentaje admite como máximo dos decimales' };
        }
    } else if (value < 0) {
        return { valid: false, message: 'El descuento no puede ser negativo' };
    }

    return { valid: true, message: null };
};

/**
 * Calcula el desglose completo a partir de líneas con producto y cantidad ya validados.
 * `items`: [{ product, quantity }] (producto con price, discount, name...)
 */
const calculateTotals = ({ items, coupon = null, couponCode = null, now = new Date() }) => {
    const current = now instanceof Date ? now : new Date(now);
    const lines = [];
    let itemsPriceCents = 0;

    for (const item of items || []) {
        const quantity = item.quantity;
        const product = item.product;
        const pricing = getProductPricing(product, current);

        if (pricing.unitPriceCents === null) {
            throw new PricingError('No se ha podido calcular el precio de un producto', 400, 'INVALID_PRICE');
        }

        const lineTotalCents = pricing.unitPriceCents * quantity;
        itemsPriceCents += lineTotalCents;

        const rawStock = Number(product.quantity);
        const stock = Number.isFinite(rawStock) ? Math.max(0, Math.floor(rawStock)) : 0;

        lines.push({
            product: String(product._id || product.id),
            name: product.name || '',
            quantity,
            unitPrice: fromCents(pricing.unitPriceCents),
            unitPriceCents: pricing.unitPriceCents,
            lineTotal: fromCents(lineTotalCents),
            lineTotalCents,
            originalPrice: pricing.originalPrice,
            finalPrice: pricing.finalPrice,
            isOnSale: pricing.isOnSale,
            discountPercentage: pricing.discountPercentage,
            stock
        });
    }

    const normalizedCode = normalizeCouponCode(couponCode);
    let couponResult = null;

    if (normalizedCode) {
        if (coupon) {
            couponResult = calculateCouponDiscount(coupon, itemsPriceCents, current);
        } else {
            couponResult = {
                applicable: false,
                discountCents: 0,
                reason: 'not_found',
                message: 'Cupón no encontrado',
                code: normalizedCode,
                type: null,
                discount: null
            };
        }
    }

    const discountCents = couponResult ? couponResult.discountCents : 0;
    const shippingPriceCents = 0;
    const totalCents = Math.max(0, itemsPriceCents - discountCents) + shippingPriceCents;
    const taxPriceCents = Math.round((totalCents * VAT_RATE_PERCENT) / (100 + VAT_RATE_PERCENT));
    const baseImponibleCents = totalCents - taxPriceCents;

    const couponInfo = couponResult
        ? {
            requestedCode: normalizedCode,
            applied: couponResult.applicable === true,
            code: couponResult.applicable ? couponResult.code : normalizedCode,
            type: couponResult.type,
            discount: couponResult.discount,
            description: coupon ? (coupon.description || null) : null,
            message: couponResult.message,
            reason: couponResult.reason,
            discountAmount: fromCents(discountCents),
            discountCents
        }
        : null;

    return {
        lines,
        itemsPrice: fromCents(itemsPriceCents),
        itemsPriceCents,
        discountAmount: fromCents(discountCents),
        discountAmountCents: discountCents,
        shippingPrice: fromCents(shippingPriceCents),
        shippingPriceCents,
        baseImponible: fromCents(baseImponibleCents),
        baseImponibleCents,
        taxPrice: fromCents(taxPriceCents),
        taxPriceCents,
        taxRate: VAT_RATE_PERCENT,
        taxIncluded: true,
        totalPrice: fromCents(totalCents),
        totalCents,
        coupon: couponInfo,
        stripeMinimum: fromCents(STRIPE_MINIMUM_CENTS),
        stripeMinimumCents: STRIPE_MINIMUM_CENTS,
        belowStripeMinimum: totalCents < STRIPE_MINIMUM_CENTS
    };
};

const matchesExpectedTotal = (expectedTotal, breakdown) => {
    if (expectedTotal === undefined || expectedTotal === null || expectedTotal === '') {
        return true;
    }
    const expectedCents = toCents(expectedTotal);
    if (expectedCents === null) return false;
    return expectedCents === breakdown.totalCents;
};

const parseRequestedItems = (items) => {
    if (!Array.isArray(items) || items.length === 0) {
        throw new PricingError('No hay productos en el pedido', 400, 'EMPTY_CART');
    }

    const totals = new Map();

    for (const item of items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            throw new PricingError('Los productos del pedido no son válidos', 400, 'INVALID_ITEMS');
        }

        const productId = typeof item.product === 'string' ? item.product.trim() : '';
        if (!productId) {
            throw new PricingError('Producto no encontrado', 404, 'PRODUCT_NOT_FOUND');
        }

        const quantity = item.quantity;
        if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
            throw new PricingError('La cantidad de cada producto debe ser un número entero mayor que cero', 400, 'INVALID_QUANTITY');
        }

        const nextQuantity = (totals.get(productId) || 0) + quantity;
        if (!Number.isSafeInteger(nextQuantity)) {
            throw new PricingError('La cantidad de cada producto debe ser un número entero mayor que cero', 400, 'INVALID_QUANTITY');
        }
        totals.set(productId, nextQuantity);
    }

    return [...totals.entries()].map(([product, quantity]) => ({ product, quantity }));
};

/**
 * Resuelve productos, existencias, rebajas vigentes y cupón contra la base de datos.
 * Usado por la ruta de desglose, la creación de pedidos y la creación de pagos.
 * Si `ownReservation` trae lo que un pedido ya tiene apartado (por ejemplo al reintentar
 * el mismo pago), esas unidades y ese uso del cupón cuentan como disponibles para él.
 */
const resolveCartQuote = async ({ items, couponCode, now = new Date(), ownReservation = null }) => {
    // Requisito diferido para que Product.js pueda usar este servicio en su pre-save sin ciclo.
    const mongoose = require('mongoose');
    const Product = require('../models/Product');
    const Coupon = require('../models/Coupon');

    const requested = parseRequestedItems(items);

    for (const line of requested) {
        if (!mongoose.Types.ObjectId.isValid(line.product)) {
            throw new PricingError('Producto no encontrado', 404, 'PRODUCT_NOT_FOUND');
        }
    }

    const ownQuantities = new Map();
    if (ownReservation && Array.isArray(ownReservation.items)) {
        for (const item of ownReservation.items) {
            const productId = item && item.product ? String(item.product) : '';
            const quantity = Number(item && item.quantity);
            if (productId && Number.isFinite(quantity) && quantity > 0) {
                ownQuantities.set(productId, (ownQuantities.get(productId) || 0) + quantity);
            }
        }
    }
    const ownCouponCode = ownReservation ? normalizeCouponCode(ownReservation.couponCode) : null;

    const products = await Product.find({ _id: { $in: requested.map((line) => line.product) } });
    const productById = new Map(products.map((product) => [String(product._id), product]));
    const resolvedItems = [];

    for (const line of requested) {
        const product = productById.get(line.product);
        if (!product || product.isActive === false) {
            throw new PricingError('Producto no encontrado', 404, 'PRODUCT_NOT_FOUND');
        }

        const rawStock = Number(product.quantity);
        const available = Number.isFinite(rawStock) ? Math.max(0, Math.floor(rawStock)) : 0;
        const ownQuantity = ownQuantities.get(line.product) || 0;
        const effectiveAvailable = available + ownQuantity;
        if (line.quantity > effectiveAvailable) {
            throw new PricingError(`Stock insuficiente para ${product.name}. Disponible: ${effectiveAvailable}`, 400, 'INSUFFICIENT_STOCK');
        }

        const productForQuote = ownQuantity > 0
            ? { ...product.toObject(), quantity: effectiveAvailable }
            : product;
        resolvedItems.push({ product: productForQuote, quantity: line.quantity });
    }

    if (couponCode !== undefined && couponCode !== null && typeof couponCode !== 'string') {
        throw new PricingError('El cupón no es válido', 400, 'INVALID_COUPON');
    }

    const normalizedCode = normalizeCouponCode(couponCode);
    const coupon = normalizedCode
        ? await Coupon.findOne({ code: normalizedCode })
        : null;

    const couponForQuote = coupon && ownCouponCode && normalizedCode === ownCouponCode
        ? {
            ...coupon.toObject(),
            usedCount: Math.max(0, Number(coupon.usedCount) - 1)
        }
        : coupon;

    const breakdown = calculateTotals({
        items: resolvedItems,
        coupon: couponForQuote,
        couponCode: normalizedCode,
        now
    });

    return { breakdown, items: resolvedItems, coupon, requestedCode: normalizedCode };
};

module.exports = {
    VAT_RATE_PERCENT,
    STRIPE_MINIMUM_CENTS,
    PricingError,
    toCents,
    fromCents,
    isDiscountActive,
    getProductPricing,
    getProductUnitPriceCents,
    applyProductPricing,
    validateCoupon,
    calculateCouponDiscount,
    calculateTotals,
    matchesExpectedTotal,
    normalizeCouponCode,
    validateCouponDiscountValue,
    parseRequestedItems,
    resolveCartQuote
};
