// Reglas de negocio de las devoluciones: transiciones de estado, unidades que
// quedan por devolver y tope de importe (en céntimos). Lo usan las rutas de
// devoluciones y, más adelante, los reembolsos de Stripe (#41).

const { toCents, fromCents } = require('./pricingService');

const RETURN_STATUSES = [
    'pendiente',
    'aprobada',
    'recibida',
    'inspeccion',
    'reembolsada',
    'rechazada',
    'cancelada'
];

// Estados que ocupan unidades del pedido (todo menos rechazada y cancelada).
const COUNTED_STATUSES = ['pendiente', 'aprobada', 'recibida', 'inspeccion', 'reembolsada'];

// Solo un estado activo como mucho por pedido (lo garantiza también el índice).
const ACTIVE_STATUSES = ['pendiente', 'aprobada', 'recibida', 'inspeccion'];

const ALLOWED_TRANSITIONS = {
    pendiente: ['aprobada', 'rechazada', 'cancelada'],
    aprobada: ['recibida', 'rechazada'],
    recibida: ['inspeccion', 'reembolsada', 'rechazada'],
    inspeccion: ['reembolsada', 'rechazada'],
    reembolsada: [],
    rechazada: [],
    cancelada: []
};

class ReturnError extends Error {
    constructor(message, status = 400, code = null) {
        super(message);
        this.name = 'ReturnError';
        this.status = status;
        this.code = code;
    }
}

const isReturnStatus = (status) => RETURN_STATUSES.includes(status);

const canTransition = (from, to) => (
    Array.isArray(ALLOWED_TRANSITIONS[from]) && ALLOWED_TRANSITIONS[from].includes(to)
);

const assertTransition = (from, to) => {
    if (!isReturnStatus(to)) {
        throw new ReturnError('Estado de devolución no válido', 400, 'INVALID_STATUS');
    }
    if (!canTransition(from, to)) {
        throw new ReturnError('No se puede cambiar la devolución a ese estado', 400, 'INVALID_TRANSITION');
    }
};

const getAllowedTransitions = (from) => ALLOWED_TRANSITIONS[from] || [];

const productIdOf = (value) => {
    if (!value) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'object' && value._id) return String(value._id);
    return String(value);
};

const toQuantity = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.trunc(n);
};

// Valida y agrupa las líneas que manda el cliente: [{ product, quantity }].
const parseRequestedReturnItems = (items) => {
    if (!Array.isArray(items) || items.length === 0) {
        throw new ReturnError('Debes indicar al menos un producto para devolver', 400, 'INVALID_ITEMS');
    }

    const totals = new Map();
    for (const item of items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
            throw new ReturnError('Los productos de la devolución no son válidos', 400, 'INVALID_ITEMS');
        }
        const productId = typeof item.product === 'string' ? item.product.trim() : '';
        if (!productId) {
            throw new ReturnError('Producto no encontrado en el pedido', 400, 'PRODUCT_NOT_FOUND');
        }
        const quantity = item.quantity;
        if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
            throw new ReturnError('La cantidad de cada producto debe ser un número entero mayor que cero', 400, 'INVALID_QUANTITY');
        }
        const next = (totals.get(productId) || 0) + quantity;
        if (!Number.isSafeInteger(next)) {
            throw new ReturnError('La cantidad de cada producto debe ser un número entero mayor que cero', 400, 'INVALID_QUANTITY');
        }
        totals.set(productId, next);
    }

    return totals;
};

// Unidades compradas por producto, sumando líneas repetidas del pedido.
const buildOrderCatalog = (order) => {
    const quantities = new Map();
    const weightsCents = new Map();
    let totalQuantity = 0;
    let totalWeightCents = 0;

    for (const item of (order && order.items) || []) {
        const id = productIdOf(item && item.product);
        const quantity = toQuantity(item && item.quantity);
        if (!id || quantity <= 0) continue;

        const priceCents = Math.max(0, toCents(item.price) || 0);
        const weightCents = priceCents * quantity;

        quantities.set(id, (quantities.get(id) || 0) + quantity);
        weightsCents.set(id, (weightsCents.get(id) || 0) + weightCents);
        totalQuantity += quantity;
        totalWeightCents += weightCents;
    }

    return { quantities, weightsCents, totalQuantity, totalWeightCents };
};

// Suma unidades de devoluciones que ocupan pedido (no rechazadas ni canceladas).
const sumCountedReturnQuantities = (returns) => {
    const totals = new Map();
    for (const returnRequest of returns || []) {
        if (!returnRequest) continue;
        const status = returnRequest.status || 'pendiente';
        if (!COUNTED_STATUSES.includes(status)) continue;
        for (const item of returnRequest.items || []) {
            const id = productIdOf(item && item.product);
            const quantity = toQuantity(item && item.quantity);
            if (!id || quantity <= 0) continue;
            totals.set(id, (totals.get(id) || 0) + quantity);
        }
    }
    return totals;
};

const sumItemQuantities = (items) => {
    const totals = new Map();
    for (const item of items || []) {
        const id = productIdOf(item && item.product);
        const quantity = toQuantity(item && item.quantity);
        if (!id || quantity <= 0) continue;
        totals.set(id, (totals.get(id) || 0) + quantity);
    }
    return totals;
};

const addQuantities = (a, b) => {
    const totals = new Map(a);
    for (const [id, quantity] of b) {
        totals.set(id, (totals.get(id) || 0) + quantity);
    }
    return totals;
};

const getPendingQuantities = (order, returns) => {
    const catalog = buildOrderCatalog(order);
    const returned = sumCountedReturnQuantities(returns);
    const pending = new Map();
    for (const [id, bought] of catalog.quantities) {
        pending.set(id, Math.max(0, bought - (returned.get(id) || 0)));
    }
    return pending;
};

const validateRequestedQuantities = ({ order, returns, requestedTotals }) => {
    const catalog = buildOrderCatalog(order);
    const pending = getPendingQuantities(order, returns);
    const names = new Map();
    for (const item of (order && order.items) || []) {
        const id = productIdOf(item && item.product);
        if (id && !names.has(id)) names.set(id, item.name || 'el producto');
    }

    for (const [productId, quantity] of requestedTotals) {
        if (!catalog.quantities.has(productId)) {
            throw new ReturnError('Producto no encontrado en el pedido', 400, 'PRODUCT_NOT_IN_ORDER');
        }
        const available = pending.get(productId) || 0;
        if (quantity > available) {
            throw new ReturnError(
                `No puedes devolver más unidades de las pendientes de ${names.get(productId)} (quedan ${available})`,
                400,
                'QUANTITY_EXCEEDS_PENDING'
            );
        }
    }

    return pending;
};

// Lo pagado por los artículos del pedido: total menos gastos de envío.
// Los pedidos antiguos (IVA sumado) siguen valiendo porque totalPrice es lo cobrado.
const getPaidItemsCents = (order) => {
    const totalCents = Math.max(0, toCents(order && order.totalPrice) || 0);
    const shippingCents = Math.max(0, toCents(order && order.shippingPrice) || 0);
    return Math.max(0, totalCents - shippingCents);
};

const areAllUnitsReturned = (catalog, returnedQuantities) => {
    if (catalog.totalQuantity <= 0) return false;
    for (const [id, bought] of catalog.quantities) {
        const returned = Math.min(bought, returnedQuantities.get(id) || 0);
        if (returned < bought) return false;
    }
    return true;
};

// Importe proporcional de las unidades devueltas hasta ahora, ponderado por el
// precio de cada línea del pedido. Reparte el descuento del cupón en proporción.
const proportionalEntitlementCents = ({ catalog, paidItemsCents, returnedQuantities }) => {
    if (paidItemsCents <= 0) return 0;
    if (areAllUnitsReturned(catalog, returnedQuantities)) return paidItemsCents;

    if (catalog.totalWeightCents > 0) {
        let returnedWeight = 0;
        for (const [id, quantity] of returnedQuantities) {
            const bought = catalog.quantities.get(id) || 0;
            if (bought <= 0) continue;
            const counted = Math.min(bought, quantity);
            returnedWeight += (catalog.weightsCents.get(id) || 0) * (counted / bought);
        }
        const fraction = returnedWeight / catalog.totalWeightCents;
        return Math.max(0, Math.min(paidItemsCents, Math.round(paidItemsCents * fraction)));
    }

    // Sin precios en las líneas pero con total pagado: reparto por unidades.
    if (catalog.totalQuantity > 0) {
        let returnedUnits = 0;
        for (const [id, bought] of catalog.quantities) {
            returnedUnits += Math.min(bought, returnedQuantities.get(id) || 0);
        }
        const fraction = returnedUnits / catalog.totalQuantity;
        return Math.max(0, Math.min(paidItemsCents, Math.round(paidItemsCents * fraction)));
    }

    return 0;
};

const sumRefundedCents = (returns) => {
    let total = 0;
    for (const returnRequest of returns || []) {
        if (!returnRequest) continue;
        const status = returnRequest.status || 'pendiente';
        if (status !== 'reembolsada') continue;
        const cents = toCents(returnRequest.refundAmount) || 0;
        if (cents > 0) total += cents;
    }
    return total;
};

/**
 * Calcula el tope de reembolso de una devolución y el importe por defecto.
 * `previousReturns` son las demás devoluciones del mismo pedido (sin la actual).
 * `items` son las líneas de la devolución que se está valorando.
 * `externalRefundedCents` son reembolsos del pedido ajenos a devoluciones (panel de Stripe o cancelación).
 * Si una sola devolución incluye todas las unidades del pedido, el tope incluye los gastos de envío.
 * El resultado son céntimos enteros para no arrastrar errores de redondeo.
 */
const calculateRefundLimit = ({
    order,
    previousReturns = [],
    items = [],
    externalRefundedCents = 0
}) => {
    const catalog = buildOrderCatalog(order);
    const totalPaidCents = Math.max(0, toCents(order && order.totalPrice) || 0);
    const paidItemsCents = getPaidItemsCents(order);
    const previousCounted = sumCountedReturnQuantities(previousReturns);
    const candidateQuantities = sumItemQuantities(items);
    const allCounted = addQuantities(previousCounted, candidateQuantities);

    // Los gastos de envío solo entran si esta devolución por sí sola incluye todas
    // las unidades del pedido; en devoluciones parciales (aunque sumen el pedido) no.
    const candidateCoversWholeOrder = areAllUnitsReturned(catalog, candidateQuantities);
    const previousHasCountedUnits = Array.from(previousCounted.values()).some((quantity) => quantity > 0);
    const entitlementCents = candidateCoversWholeOrder && !previousHasCountedUnits
        ? totalPaidCents
        : proportionalEntitlementCents({
            catalog,
            paidItemsCents,
            returnedQuantities: allCounted
        });
    const previousEntitlementCents = proportionalEntitlementCents({
        catalog,
        paidItemsCents,
        returnedQuantities: previousCounted
    });
    // Lo que corresponde a las unidades de esta devolución, sin arrastrar
    // céntimos de las anteriores (la diferencia acumulada suma el total exacto).
    const thisEntitlementCents = Math.max(0, entitlementCents - previousEntitlementCents);
    const previousRefundedCents = sumRefundedCents(previousReturns);
    const externalCents = Math.max(0, Math.floor(Number(externalRefundedCents) || 0));
    const remainingPaidCents = Math.max(0, totalPaidCents - previousRefundedCents - externalCents);
    const capCents = Math.max(0, Math.min(thisEntitlementCents, remainingPaidCents));

    return {
        capCents,
        capAmount: fromCents(capCents),
        defaultRefundCents: capCents,
        entitlementCents,
        previousEntitlementCents,
        thisEntitlementCents,
        paidItemsCents,
        totalPaidCents,
        previousRefundedCents,
        externalRefundedCents: externalCents
    };
};

const normalizeRefundAmountCents = (value) => {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new ReturnError('El importe de reembolso no es válido', 400, 'INVALID_REFUND_AMOUNT');
    }
    const cents = Math.round(value * 100);
    if (!Number.isSafeInteger(cents)) {
        throw new ReturnError('El importe de reembolso no es válido', 400, 'INVALID_REFUND_AMOUNT');
    }
    return cents;
};

const assertRefundAmountWithinCap = (amount, capCents) => {
    const cents = normalizeRefundAmountCents(amount);
    if (cents > capCents) {
        throw new ReturnError(
            `El importe de reembolso no puede superar ${fromCents(capCents).toFixed(2)} €`,
            400,
            'REFUND_AMOUNT_EXCEEDS_CAP'
        );
    }
    return fromCents(cents);
};

module.exports = {
    RETURN_STATUSES,
    COUNTED_STATUSES,
    ACTIVE_STATUSES,
    ALLOWED_TRANSITIONS,
    ReturnError,
    isReturnStatus,
    canTransition,
    assertTransition,
    getAllowedTransitions,
    parseRequestedReturnItems,
    buildOrderCatalog,
    sumCountedReturnQuantities,
    getPendingQuantities,
    validateRequestedQuantities,
    getPaidItemsCents,
    proportionalEntitlementCents,
    calculateRefundLimit,
    normalizeRefundAmountCents,
    assertRefundAmountWithinCap
};
