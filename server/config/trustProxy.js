const INVALID_MESSAGE = 'TRUST_PROXY debe ser un número entero mayor o igual que 0 (número exacto de proxies delante); se ignora y no se confía en cabeceras de proxy.';

// Interpreta TRUST_PROXY sin aceptar `true` ni valores raros.
// Devuelve el número de proxies a confiar (o false para no confiar en ninguno) y un aviso seguro para el registro.
const parseTrustProxy = (rawValue) => {
    if (rawValue === undefined || rawValue === null) {
        return {
            value: false,
            warning: 'TRUST_PROXY no está configurada; no se confía en cabeceras de proxy.'
        };
    }

    const text = String(rawValue).trim();

    if (text === '') {
        return {
            value: false,
            warning: 'TRUST_PROXY está vacía; no se confía en cabeceras de proxy.'
        };
    }

    if (!/^\d+$/.test(text)) {
        return { value: false, warning: INVALID_MESSAGE };
    }

    const hops = Number(text);

    if (!Number.isSafeInteger(hops)) {
        return { value: false, warning: INVALID_MESSAGE };
    }

    if (hops === 0) {
        return {
            value: false,
            warning: 'TRUST_PROXY no permite confiar en cabeceras de proxy (valor cero); no se confía en ninguna.'
        };
    }

    return { value: hops, warning: null };
};

const applyTrustProxy = (app, rawValue = process.env.TRUST_PROXY, logger = console) => {
    const { value, warning } = parseTrustProxy(rawValue);

    if (warning) {
        logger.warn(`[seguridad] ${warning}`);
    }

    app.set('trust proxy', value);
    return value;
};

module.exports = {
    parseTrustProxy,
    applyTrustProxy
};
