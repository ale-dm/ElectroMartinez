import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { useDispatch } from 'react-redux';
import { URLDevelopment } from './URL';
import { syncCartPricing } from '../data/reducers/cart';

const detectChanges = (items, lines) => {
    const lineByProduct = new Map((lines || []).map((line) => [String(line.product), line]));
    const changes = [];

    items.forEach((item) => {
        const line = lineByProduct.get(String(item._id));
        if (!line) return;

        if (Math.abs(Number(item.price) - line.unitPrice) > 0.001) {
            changes.push({
                type: 'price',
                product: String(item._id),
                name: line.name,
                oldValue: Number(item.price),
                newValue: line.unitPrice
            });
        }

        if (line.stock !== undefined && Number(item.stock) !== line.stock) {
            changes.push({
                type: 'stock',
                product: String(item._id),
                name: line.name,
                oldValue: Number(item.stock),
                newValue: line.stock
            });
        }
    });

    return changes;
};

// Pide al servidor el desglose del carrito (precios vigentes, cupón, IVA y total).
export default function useCartQuote(items, couponCode = '') {
    const dispatch = useDispatch();
    const [quote, setQuote] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [changes, setChanges] = useState([]);
    const [reloadToken, setReloadToken] = useState(0);
    const requestSeq = useRef(0);

    const itemsKey = items
        .map((item) => `${item._id}:${item.quantity}`)
        .join('|');

    useEffect(() => {
        if (!items.length) {
            requestSeq.current += 1;
            setQuote(null);
            setLoading(false);
            setError(null);
            setChanges([]);
            return undefined;
        }

        const controller = new AbortController();
        const requestId = ++requestSeq.current;

        setLoading(true);
        setError(null);

        const body = {
            items: items.map((item) => ({ product: item._id, quantity: item.quantity }))
        };
        if (couponCode) {
            body.couponCode = couponCode;
        }

        const token = localStorage.getItem('token');
        const config = { signal: controller.signal };
        if (token) {
            config.headers = { 'x-auth-token': token };
        }

        axios.post(`${URLDevelopment}/api/order/quote`, body, config)
            .then((res) => {
                if (requestId !== requestSeq.current) return;
                const data = res.data;
                const detected = detectChanges(items, data.lines);
                setQuote(data);
                setChanges(detected);
                if (detected.length > 0) {
                    dispatch(syncCartPricing(data.lines));
                }
                setLoading(false);
            })
            .catch((err) => {
                if (requestId !== requestSeq.current) return;
                if (axios.isCancel?.(err) || err?.code === 'ERR_CANCELED') return;
                setQuote(null);
                setChanges([]);
                setError(
                    err.response?.data?.msg
                    || 'No se ha podido calcular el total. Comprueba tu conexión e inténtalo de nuevo.'
                );
                setLoading(false);
            });

        return () => controller.abort();
    }, [itemsKey, couponCode, reloadToken, dispatch]);

    const retry = useCallback(() => {
        setReloadToken((value) => value + 1);
    }, []);

    return {
        quote,
        loading,
        error,
        changes,
        retry
    };
}
