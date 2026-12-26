const PAYMENT_METHOD_LABELS = {
    transferencia: 'Transferencia Bancaria',
    contrareembolso: 'Contrareembolso',
    tarjeta: 'Tarjeta de Crédito/Débito',
    stripe: 'Tarjeta (Stripe)',
    card: 'Tarjeta',
    paypal: 'PayPal',
    revolut_pay: 'Revolut Pay',
    apple_pay: 'Apple Pay',
    google_pay: 'Google Pay'
};

export const paymentMethodLabel = (method) => PAYMENT_METHOD_LABELS[method] || method || '—';

export default paymentMethodLabel;
