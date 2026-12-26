const toCents = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? Math.round(number * 100) : null;
};

// Solo presentación: un pedido cancelado, pagado y con todo lo pagado devuelto se muestra como reembolsado.
export const isCanceledAndFullyRefunded = (order) => {
    if (!order) return false;
    if (order.orderStatus !== 'cancelado' || order.paymentStatus !== 'pagado') return false;

    const totalCents = toCents(order.totalPrice);
    if (totalCents === null || totalCents <= 0) return false;

    const refundedCents = toCents(order.refundedAmount);
    if (refundedCents === null) return false;

    return refundedCents >= totalCents;
};

export const displayPaymentStatus = (order) => (
    isCanceledAndFullyRefunded(order) ? 'reembolsado' : order?.paymentStatus
);

export default displayPaymentStatus;
