import React, { useState, useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import axios from 'axios';
import { loadStripe } from '@stripe/stripe-js';
import { EmbeddedCheckoutProvider, EmbeddedCheckout } from '@stripe/react-stripe-js';
import Container from '../components/container/Container';
import { selectCartItems } from '../data/reducers/cart';
import { URLDevelopment } from '../helpers/URL';
import { STRIPE_PUBLISHABLE_KEY } from '../config/stripe';
import useCartQuote from '../helpers/useCartQuote';

const PENDING_ORDER_STORAGE_KEY = 'pendingOrderToClear';
const stripePromise = STRIPE_PUBLISHABLE_KEY ? loadStripe(STRIPE_PUBLISHABLE_KEY) : null;

const emptyForm = {
    fullName: '',
    email: '',
    phone: '',
    address: '',
    city: '',
    postalCode: '',
    country: 'España',
    notes: ''
};

const Checkout = () => {
    const navigate = useNavigate();
    const items = useSelector(selectCartItems);
    const isAuth = useSelector(state => state.auth.isAuthenticated);
    const authLoading = useSelector(state => state.auth.loading);

    const [couponCode, setCouponCode] = useState('');
    const [appliedCouponCode, setAppliedCouponCode] = useState('');
    const [validatingCoupon, setValidatingCoupon] = useState(false);
    const pendingCouponRef = useRef(null);
    const [formData, setFormData] = useState(emptyForm);
    const editedFieldsRef = useRef(new Set());
    const [creatingSession, setCreatingSession] = useState(false);
    const startingRef = useRef(false);
    const [session, setSession] = useState(null);
    const [sessionError, setSessionError] = useState('');
    const paymentStartedRef = useRef(false);

    const { quote, loading: quoteLoading, error: quoteError, changes, retry } = useCartQuote(items, appliedCouponCode);
    const couponApplied = Boolean(quote?.coupon?.applied);
    const quoteReady = Boolean(quote && !quoteError && !quoteLoading);
    const lineByProduct = new Map((quote?.lines || []).map((line) => [String(line.product), line]));
    const changedNames = [...new Set(changes.map((change) => change.name).filter(Boolean))];
    const total = quote?.totalPrice ?? 0;
    const belowStripeMinimum = Boolean(quote && quote.totalCents < quote.stripeMinimumCents);
    const stripeConfigured = Boolean(STRIPE_PUBLISHABLE_KEY);
    const itemsKey = items.map((item) => `${item._id}:${item.quantity}`).join('|');
    const appliedCoupon = couponApplied ? (quote?.coupon?.code || appliedCouponCode) : '';
    const trimmedAddressKey = [
        formData.fullName,
        formData.email,
        formData.phone,
        formData.address,
        formData.city,
        formData.postalCode,
        formData.notes
    ].map((value) => String(value || '').trim()).join('|');
    const checkoutKey = `${itemsKey}||${appliedCoupon}||${trimmedAddressKey}`;
    const sessionActive = Boolean(session && session.key === checkoutKey);
    const latestCheckoutKeyRef = useRef(checkoutKey);
    latestCheckoutKeyRef.current = checkoutKey;

    // Avisar del resultado de validar el cupón cuando responde el servidor
    useEffect(() => {
        if (quoteLoading) return;
        const pending = pendingCouponRef.current;
        if (pending && quote && quote.coupon && quote.coupon.requestedCode === pending) {
            pendingCouponRef.current = null;
            setValidatingCoupon(false);
            if (quote.coupon.applied) {
                toast.success(quote.coupon.message || 'Cupón aplicado');
            } else {
                toast.error(quote.coupon.message || 'Cupón no válido');
            }
        } else if (!quote || quoteError) {
            pendingCouponRef.current = null;
            setValidatingCoupon(false);
        }
    }, [quote, quoteLoading, quoteError]);

    // Rellenar con la dirección del último pedido del propio usuario
    useEffect(() => {
        if (!isAuth) return undefined;
        let active = true;

        const loadLastAddress = async () => {
            try {
                const response = await axios.get(`${URLDevelopment}/api/order/user`, {
                    headers: { 'x-auth-token': localStorage.getItem('token') }
                });
                if (!active) return;
                const orders = Array.isArray(response.data) ? response.data : [];
                const latest = orders.find((order) => order && order.shippingAddress);
                if (!latest) return;
                if (paymentStartedRef.current) return;
                const address = latest.shippingAddress;
                setFormData((previous) => {
                    const next = { ...previous };
                    const fields = ['fullName', 'email', 'phone', 'address', 'city', 'postalCode', 'notes'];
                    fields.forEach((field) => {
                        const value = typeof address[field] === 'string' ? address[field].trim() : '';
                        if (!value) return;
                        if (editedFieldsRef.current.has(field)) return;
                        if (String(previous[field] || '').trim()) return;
                        next[field] = value;
                    });
                    return next;
                });
            } catch (error) {
                // Si no se puede leer el último pedido, el formulario sigue vacío y se puede rellenar a mano.
            }
        };

        loadLastAddress();
        return () => {
            active = false;
        };
    }, [isAuth]);

    // Si cambia la dirección, el carrito o el cupón, el pago iniciado deja de valer.
    useEffect(() => {
        if (session && session.key !== checkoutKey) {
            setSession(null);
            setSessionError('');
        }
    }, [checkoutKey, session]);

    const handleChange = (event) => {
        const { name, value } = event.target;
        editedFieldsRef.current.add(name);
        setFormData((previous) => ({ ...previous, [name]: value }));
    };

    const handleValidateCoupon = () => {
        const normalized = couponCode.trim().toUpperCase();
        if (!normalized) {
            toast.error('Ingresa un código de cupón');
            return;
        }

        setValidatingCoupon(true);
        pendingCouponRef.current = normalized;
        if (normalized === appliedCouponCode) {
            retry();
        } else {
            setAppliedCouponCode(normalized);
        }
    };

    const handleRemoveCoupon = () => {
        setAppliedCouponCode('');
        setCouponCode('');
        pendingCouponRef.current = null;
        setValidatingCoupon(false);
        toast.info('Cupón eliminado');
    };

    const validateForm = () => {
        const { fullName, email, phone, address, city, postalCode } = formData;

        if (!fullName.trim()) {
            toast.error('El nombre completo es obligatorio');
            return false;
        }
        if (!email.trim() || !/\S+@\S+\.\S+/.test(email.trim())) {
            toast.error('Email inválido');
            return false;
        }
        if (!phone.trim()) {
            toast.error('El teléfono es obligatorio');
            return false;
        }
        if (!address.trim()) {
            toast.error('La dirección es obligatoria');
            return false;
        }
        if (!city.trim()) {
            toast.error('La ciudad es obligatoria');
            return false;
        }
        if (!postalCode.trim()) {
            toast.error('El código postal es obligatorio');
            return false;
        }

        return true;
    };

    const startPayment = async () => {
        if (startingRef.current) return;

        if (!isAuth) {
            toast.error('Debes iniciar sesión para realizar un pedido');
            navigate('/login');
            return;
        }

        if (items.length === 0) {
            toast.error('El carrito está vacío');
            return;
        }

        if (!validateForm()) {
            return;
        }

        if (!quoteReady || !quote) {
            toast.error(quoteError || 'No se ha podido calcular el total. Inténtalo de nuevo antes de pagar.');
            return;
        }

        if (belowStripeMinimum) {
            toast.error(`El importe total (${total.toFixed(2)}€) es inferior al mínimo que admite Stripe (0,50€).`);
            return;
        }

        if (!stripeConfigured) {
            const message = 'No se puede pagar ahora: falta configurar la clave publicable de Stripe en la web.';
            setSessionError(message);
            toast.error(message);
            return;
        }

        startingRef.current = true;
        paymentStartedRef.current = true;
        setCreatingSession(true);
        setSessionError('');
        const keyAtStart = checkoutKey;

        try {
            const payload = {
                items: items.map((item) => ({
                    product: item._id,
                    quantity: item.quantity
                })),
                shippingAddress: {
                    fullName: formData.fullName.trim(),
                    email: formData.email.trim(),
                    phone: formData.phone.trim(),
                    address: formData.address.trim(),
                    city: formData.city.trim(),
                    postalCode: formData.postalCode.trim(),
                    country: 'España',
                    ...(formData.notes.trim() ? { notes: formData.notes.trim() } : {})
                },
                expectedTotal: quote.totalPrice
            };
            if (couponApplied && appliedCoupon) {
                payload.couponCode = appliedCoupon;
            }

            const response = await axios.post(
                `${URLDevelopment}/api/stripe/create-checkout-session`,
                payload,
                {
                    headers: {
                        'Content-Type': 'application/json',
                        'x-auth-token': localStorage.getItem('token')
                    }
                }
            );

            const data = response.data || {};
            if (!data.clientSecret || !data.orderId) {
                throw new Error('No se ha podido iniciar el pago. Inténtalo de nuevo.');
            }

            try {
                sessionStorage.setItem(PENDING_ORDER_STORAGE_KEY, String(data.orderId));
            } catch (storageError) {
                // Sin almacenamiento la confirmación se ve igual, solo que no podrá vaciar el carrito sola.
            }

            setSession({
                clientSecret: data.clientSecret,
                orderId: data.orderId,
                orderNumber: data.orderNumber,
                key: keyAtStart
            });
        } catch (error) {
            const data = error.response?.data;
            const message = (data && typeof data.msg === 'string' && data.msg.trim())
                ? data.msg
                : (error.message === 'No se ha podido iniciar el pago. Inténtalo de nuevo.'
                    ? error.message
                    : 'No se ha podido iniciar el pago. Comprueba tu conexión e inténtalo de nuevo.');
            setSessionError(message);
            toast.error(message);
            if (data?.code === 'TOTAL_CHANGED' || data?.code === 'INSUFFICIENT_STOCK' || data?.code === 'COUPON_EXHAUSTED') {
                retry();
            }
        } finally {
            startingRef.current = false;
            setCreatingSession(false);
        }
    };

    const handleSubmit = (event) => {
        event.preventDefault();
        startPayment();
    };

    const handleRetryStart = () => {
        setSessionError('');
        if (!quoteReady) {
            retry();
            return;
        }
        startPayment();
    };

    const handleComplete = () => {
        if (!session?.orderId) return;
        navigate(`/pedido-confirmado/${session.orderId}`);
    };

    if (authLoading) {
        return (
            <Container>
                <div className='min-h-screen py-12 flex items-center justify-center'>
                    <span className='material-symbols-outlined animate-spin text-primary' style={{ fontSize: '60px' }}>
                        progress_activity
                    </span>
                </div>
            </Container>
        );
    }

    if (!isAuth) {
        return (
            <Container>
                <div className='min-h-screen py-12'>
                    <div className='text-center py-20 max-w-lg mx-auto px-4'>
                        <span className='material-symbols-outlined text-gray-300' style={{ fontSize: '96px' }}>
                            lock
                        </span>
                        <h2 className='text-2xl sm:text-3xl font-bold text-secondary mt-6 mb-4'>
                            Inicia sesión para pagar
                        </h2>
                        <p className='text-gray-600 mb-8'>
                            Necesitas una cuenta para completar el pedido. Tu carrito se conserva.
                        </p>
                        <div className='flex flex-col sm:flex-row gap-3 justify-center'>
                            <Link
                                to='/login'
                                className='bg-primary hover:bg-yellow-600 text-white font-bold py-3 px-8 rounded-lg transition-colors'
                            >
                                Iniciar Sesión
                            </Link>
                            <Link
                                to='/carrito'
                                className='bg-gray-200 hover:bg-gray-300 text-secondary font-bold py-3 px-8 rounded-lg transition-colors'
                            >
                                Volver al Carrito
                            </Link>
                        </div>
                    </div>
                </div>
            </Container>
        );
    }

    if (items.length === 0) {
        return (
            <Container>
                <div className='min-h-screen py-12'>
                    <div className='text-center py-20 px-4'>
                        <span className='material-symbols-outlined text-gray-300' style={{ fontSize: '120px' }}>
                            shopping_cart
                        </span>
                        <h2 className='text-3xl font-bold text-secondary mt-6 mb-4'>
                            Tu carrito está vacío
                        </h2>
                        <p className='text-gray-600 mb-8'>
                            Añade productos al carrito antes de proceder al checkout
                        </p>
                        <button
                            onClick={() => navigate('/shop')}
                            className='bg-primary hover:bg-yellow-600 text-white font-bold py-3 px-8 rounded-lg transition-colors'
                        >
                            Ir a la Tienda
                        </button>
                    </div>
                </div>
            </Container>
        );
    }

    return (
        <Container>
            <div className='min-h-screen py-8 sm:py-12'>
                {/* Header */}
                <div className='mb-6 sm:mb-8'>
                    <h1 className='text-3xl sm:text-4xl font-bold text-secondary mb-2 flex items-center gap-3'>
                        <span className='material-symbols-outlined' style={{ fontSize: '40px' }}>shopping_bag</span>
                        Finalizar Pedido
                    </h1>
                    <p className='text-gray-600'>
                        Indica la dirección de envío y paga con tarjeta en esta misma pantalla
                    </p>
                </div>

                <form onSubmit={handleSubmit}>
                    <div className='grid grid-cols-1 lg:grid-cols-3 gap-6 sm:gap-8'>
                        {/* Formulario de envío y pago */}
                        <div className='lg:col-span-2 space-y-6 min-w-0'>
                            {/* Dirección de envío */}
                            <div className='bg-white rounded-lg shadow-lg p-4 sm:p-6'>
                                <h2 className='text-xl sm:text-2xl font-bold text-secondary mb-5 flex items-center gap-2'>
                                    <span className='material-symbols-outlined'>local_shipping</span>
                                    Dirección de Envío
                                </h2>

                                <div className='space-y-4'>
                                    <div className='grid grid-cols-1 sm:grid-cols-2 gap-4'>
                                        <div className='min-w-0'>
                                            <label className='block text-sm font-medium text-gray-700 mb-2' htmlFor='fullName'>
                                                Nombre Completo *
                                            </label>
                                            <input
                                                id='fullName'
                                                type='text'
                                                name='fullName'
                                                value={formData.fullName}
                                                onChange={handleChange}
                                                autoComplete='name'
                                                className='w-full min-w-0 px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                                required
                                            />
                                        </div>
                                        <div className='min-w-0'>
                                            <label className='block text-sm font-medium text-gray-700 mb-2' htmlFor='email'>
                                                Email *
                                            </label>
                                            <input
                                                id='email'
                                                type='email'
                                                name='email'
                                                value={formData.email}
                                                onChange={handleChange}
                                                autoComplete='email'
                                                className='w-full min-w-0 px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                                required
                                            />
                                        </div>
                                    </div>
                                    <div className='min-w-0'>
                                        <label className='block text-sm font-medium text-gray-700 mb-2' htmlFor='phone'>
                                            Teléfono *
                                        </label>
                                        <input
                                            id='phone'
                                            type='tel'
                                            name='phone'
                                            value={formData.phone}
                                            onChange={handleChange}
                                            autoComplete='tel'
                                            placeholder='+34 600 000 000'
                                            className='w-full min-w-0 px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                            required
                                        />
                                    </div>
                                    <div className='min-w-0'>
                                        <label className='block text-sm font-medium text-gray-700 mb-2' htmlFor='address'>
                                            Dirección *
                                        </label>
                                        <input
                                            id='address'
                                            type='text'
                                            name='address'
                                            value={formData.address}
                                            onChange={handleChange}
                                            autoComplete='street-address'
                                            placeholder='Calle, número, piso, puerta...'
                                            className='w-full min-w-0 px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                            required
                                        />
                                    </div>
                                    <div className='grid grid-cols-1 sm:grid-cols-3 gap-4'>
                                        <div className='min-w-0'>
                                            <label className='block text-sm font-medium text-gray-700 mb-2' htmlFor='city'>
                                                Ciudad *
                                            </label>
                                            <input
                                                id='city'
                                                type='text'
                                                name='city'
                                                value={formData.city}
                                                onChange={handleChange}
                                                autoComplete='address-level2'
                                                className='w-full min-w-0 px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                                required
                                            />
                                        </div>
                                        <div className='min-w-0'>
                                            <label className='block text-sm font-medium text-gray-700 mb-2' htmlFor='postalCode'>
                                                Código Postal *
                                            </label>
                                            <input
                                                id='postalCode'
                                                type='text'
                                                name='postalCode'
                                                value={formData.postalCode}
                                                onChange={handleChange}
                                                autoComplete='postal-code'
                                                placeholder='28001'
                                                className='w-full min-w-0 px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                                required
                                            />
                                        </div>
                                        <div className='min-w-0'>
                                            <label className='block text-sm font-medium text-gray-700 mb-2' htmlFor='country'>
                                                País *
                                            </label>
                                            <input
                                                id='country'
                                                type='text'
                                                name='country'
                                                value={formData.country}
                                                readOnly
                                                className='w-full min-w-0 px-4 py-3 border border-gray-300 rounded-lg bg-gray-50 focus:outline-none'
                                            />
                                        </div>
                                    </div>
                                    <div className='min-w-0'>
                                        <label className='block text-sm font-medium text-gray-700 mb-2' htmlFor='notes'>
                                            Notas adicionales (opcional)
                                        </label>
                                        <textarea
                                            id='notes'
                                            name='notes'
                                            value={formData.notes}
                                            onChange={handleChange}
                                            rows='2'
                                            placeholder='Instrucciones de entrega, horarios preferidos, etc.'
                                            className='w-full min-w-0 px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none resize-none'
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Pago con Stripe incrustado */}
                            <div className='bg-white rounded-lg shadow-lg p-4 sm:p-6'>
                                <h2 className='text-xl sm:text-2xl font-bold text-secondary mb-2 flex items-center gap-2'>
                                    <span className='material-symbols-outlined'>credit_card</span>
                                    Pago con tarjeta
                                </h2>
                                <p className='text-sm text-gray-600 mb-4'>
                                    El pago se realiza de forma segura con Stripe, aquí mismo. Si lo abandonas o falla, tu carrito se conserva.
                                </p>

                                {!stripeConfigured && (
                                    <div className='mb-4 p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700' role='alert'>
                                        No se puede pagar ahora: falta configurar la clave publicable de Stripe en la web (VITE_STRIPE_PUBLISHABLE_KEY).
                                    </div>
                                )}

                                <div className='p-4 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-900' role='note'>
                                    <p className='font-bold mb-1 flex items-center gap-2'>
                                        <span className='material-symbols-outlined' style={{ fontSize: '20px' }}>info</span>
                                        Tarjeta de prueba de Stripe
                                    </p>
                                    <p>
                                        Usa <strong>4242 4242 4242 4242</strong>, cualquier fecha futura, cualquier CVC y un código postal de prueba (por ejemplo, 28001). No uses datos reales.
                                    </p>
                                </div>

                                {belowStripeMinimum && (
                                    <div className='mt-4 p-4 bg-yellow-50 border border-yellow-300 rounded-lg text-sm text-yellow-800' role='alert'>
                                        El importe total ({total.toFixed(2)}€) es inferior al mínimo que admite Stripe (0,50€).
                                        Quita el cupón o revisa el carrito.
                                    </div>
                                )}

                                {sessionActive && stripePromise && (
                                    <div className='mt-4 min-w-0'>
                                        <div className='mb-3 flex flex-wrap items-center justify-between gap-2'>
                                            <p className='text-sm font-semibold text-secondary'>
                                                Pedido {session.orderNumber || ''} pendiente de pago
                                            </p>
                                            <Link to='/carrito' className='text-sm text-primary hover:text-yellow-600 font-semibold'>
                                                Volver al carrito
                                            </Link>
                                        </div>
                                        <div className='w-full min-w-0'>
                                            <EmbeddedCheckoutProvider
                                                stripe={stripePromise}
                                                options={{
                                                    clientSecret: session.clientSecret,
                                                    onComplete: handleComplete
                                                }}
                                            >
                                                <EmbeddedCheckout className='w-full' />
                                            </EmbeddedCheckoutProvider>
                                        </div>
                                    </div>
                                )}

                                {creatingSession && (
                                    <div className='mt-4 p-4 bg-gray-50 rounded-lg flex items-center justify-center gap-2 text-gray-700' role='status'>
                                        <span className='material-symbols-outlined animate-spin'>progress_activity</span>
                                        Preparando el pago...
                                    </div>
                                )}

                                {sessionError && !sessionActive && (
                                    <div className='mt-4 p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700' role='alert'>
                                        <p className='break-words'>{sessionError}</p>
                                        <button
                                            type='button'
                                            onClick={handleRetryStart}
                                            disabled={creatingSession || quoteLoading}
                                            className='mt-3 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg font-semibold disabled:opacity-50 disabled:cursor-not-allowed'
                                        >
                                            Reintentar
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Resumen del pedido */}
                        <div className='lg:col-span-1 min-w-0'>
                            <div className='bg-white rounded-lg shadow-lg p-4 sm:p-6 lg:sticky lg:top-4'>
                                <h2 className='text-xl sm:text-2xl font-bold text-secondary mb-5'>
                                    Resumen del Pedido
                                </h2>

                                {/* Productos */}
                                <div className='mb-6 max-h-60 overflow-y-auto'>
                                    {items.map((item) => {
                                        const line = lineByProduct.get(String(item._id));
                                        const unitPrice = line ? line.unitPrice : item.price;
                                        const lineTotal = line ? line.lineTotal : item.price * item.quantity;
                                        return (
                                            <div key={item._id} className='flex gap-3 mb-4 pb-4 border-b border-gray-200 last:border-0'>
                                                {item.image ? (
                                                    <img
                                                        src={item.image}
                                                        alt={item.name}
                                                        className='w-16 h-16 object-cover rounded-lg flex-shrink-0'
                                                    />
                                                ) : (
                                                    <div className='w-16 h-16 bg-gray-200 rounded-lg flex items-center justify-center flex-shrink-0'>
                                                        <span className='material-symbols-outlined text-gray-400 text-sm'>
                                                            inventory_2
                                                        </span>
                                                    </div>
                                                )}
                                                <div className='flex-1 min-w-0'>
                                                    <p className='font-semibold text-sm break-words'>{item.name}</p>
                                                    <p className='text-xs text-gray-600 mt-1'>
                                                        {item.quantity} x {unitPrice.toFixed(2)}€
                                                    </p>
                                                    <p className='text-sm font-bold text-primary mt-1'>
                                                        {lineTotal.toFixed(2)}€
                                                    </p>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>

                                {/* Cupón de descuento */}
                                <div className='mb-6 p-4 bg-gradient-to-r from-primary/10 to-yellow-50 rounded-lg border border-primary/20'>
                                    <h3 className='text-sm font-bold text-secondary mb-3 flex items-center gap-2'>
                                        <span className='material-symbols-outlined text-primary'>sell</span>
                                        ¿Tienes un cupón?
                                    </h3>

                                    {!couponApplied ? (
                                        <>
                                            <div className='flex gap-2'>
                                                <input
                                                    type='text'
                                                    value={couponCode}
                                                    onChange={(event) => setCouponCode(event.target.value.toUpperCase())}
                                                    placeholder='Código de cupón'
                                                    className='flex-1 min-w-0 px-3 py-2 border-2 border-gray-300 rounded-lg focus:border-primary focus:outline-none text-sm'
                                                />
                                                <button
                                                    type='button'
                                                    onClick={handleValidateCoupon}
                                                    disabled={validatingCoupon || !quoteReady}
                                                    className='px-4 py-2 bg-primary hover:bg-yellow-600 text-white rounded-lg text-sm font-bold disabled:opacity-50 disabled:cursor-not-allowed transition-colors'
                                                >
                                                    {validatingCoupon ? 'Validando...' : 'Aplicar'}
                                                </button>
                                            </div>
                                            {appliedCouponCode && quote?.coupon && quote.coupon.requestedCode === appliedCouponCode && !quote.coupon.applied && (
                                                <div className='mt-2 flex items-start justify-between gap-2 text-xs text-red-700' role='alert'>
                                                    <span className='break-words'>{quote.coupon.message || 'Cupón no válido'}</span>
                                                    <button
                                                        type='button'
                                                        onClick={handleRemoveCoupon}
                                                        className='shrink-0 underline font-semibold'
                                                    >
                                                        Quitar
                                                    </button>
                                                </div>
                                            )}
                                        </>
                                    ) : (
                                        <div className='bg-white rounded-lg p-3 border border-green-500'>
                                            <div className='flex items-center justify-between mb-2'>
                                                <div className='flex items-center gap-2'>
                                                    <span className='material-symbols-outlined text-green-600 text-sm'>check_circle</span>
                                                    <span className='text-sm font-bold text-green-700'>
                                                        {quote.coupon.code}
                                                    </span>
                                                </div>
                                                <button
                                                    type='button'
                                                    onClick={handleRemoveCoupon}
                                                    aria-label='Quitar cupón'
                                                    className='text-red-500 hover:text-red-700 transition-colors'
                                                >
                                                    <span className='material-symbols-outlined text-sm'>close</span>
                                                </button>
                                            </div>
                                            {quote.coupon.description && (
                                                <p className='text-xs text-gray-600'>{quote.coupon.description}</p>
                                            )}
                                        </div>
                                    )}
                                </div>

                                {changes.length > 0 && (
                                    <div className='mb-4 p-3 rounded-lg bg-yellow-50 border border-yellow-300 text-sm text-yellow-800 break-words' role='status'>
                                        Los precios o las existencias han cambiado desde que añadiste los productos. Revisa el resumen actualizado
                                        {changedNames.length > 0 ? ` (${changedNames.join(', ')})` : ''} antes de pagar.
                                    </div>
                                )}

                                {quoteError && (
                                    <div className='mb-4 p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700' role='alert'>
                                        <p className='mb-2 break-words'>{quoteError}</p>
                                        <button
                                            type='button'
                                            onClick={retry}
                                            disabled={quoteLoading}
                                            className='px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded font-semibold disabled:opacity-50'
                                        >
                                            Reintentar
                                        </button>
                                    </div>
                                )}

                                {quoteLoading && !quote && (
                                    <div className='mb-4 flex items-center gap-2 text-gray-600' role='status'>
                                        <span className='material-symbols-outlined animate-spin' style={{ fontSize: '20px' }}>progress_activity</span>
                                        Calculando el total...
                                    </div>
                                )}

                                {/* Totales */}
                                {quote && (
                                    <div className='space-y-3 mb-6'>
                                        <div className='flex justify-between gap-2 text-gray-700'>
                                            <span>Subtotal</span>
                                            <span className='font-semibold'>{quote.itemsPrice.toFixed(2)}€</span>
                                        </div>
                                        {quote.discountAmount > 0 && (
                                            <div className='flex justify-between gap-2 text-green-600'>
                                                <span className='flex items-center gap-1'>
                                                    <span className='material-symbols-outlined text-sm'>sell</span>
                                                    Descuento
                                                </span>
                                                <span className='font-semibold'>-{quote.discountAmount.toFixed(2)}€</span>
                                            </div>
                                        )}
                                        <div className='flex justify-between gap-2 text-gray-700'>
                                            <span>Base imponible</span>
                                            <span className='font-semibold'>{quote.baseImponible.toFixed(2)}€</span>
                                        </div>
                                        <div className='flex justify-between gap-2 text-gray-700'>
                                            <span>IVA (21% incluido)</span>
                                            <span className='font-semibold'>{quote.taxPrice.toFixed(2)}€</span>
                                        </div>
                                        <div className='flex justify-between gap-2 text-gray-700'>
                                            <span>Envío</span>
                                            <span className='font-semibold text-green-600'>GRATIS</span>
                                        </div>
                                        <div className='border-t border-gray-200 pt-3'>
                                            <div className='flex justify-between items-center gap-2'>
                                                <span className='text-xl font-bold text-secondary'>Total</span>
                                                <span className='text-2xl sm:text-3xl font-bold text-primary'>{quote.totalPrice.toFixed(2)}€</span>
                                            </div>
                                            <p className='text-xs text-gray-500 mt-1'>IVA incluido</p>
                                        </div>
                                    </div>
                                )}

                                {!sessionActive ? (
                                    <button
                                        type='submit'
                                        disabled={creatingSession || quoteLoading || !quoteReady || belowStripeMinimum || !stripeConfigured}
                                        className='w-full bg-primary hover:bg-yellow-600 text-white font-bold py-4 px-6 rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed'
                                    >
                                        {creatingSession ? (
                                            <>
                                                <span className='material-symbols-outlined animate-spin'>progress_activity</span>
                                                Preparando el pago...
                                            </>
                                        ) : sessionError ? (
                                            <>
                                                <span className='material-symbols-outlined'>refresh</span>
                                                Reintentar pago
                                            </>
                                        ) : (
                                            <>
                                                <span className='material-symbols-outlined'>lock</span>
                                                Continuar al pago
                                            </>
                                        )}
                                    </button>
                                ) : (
                                    <div className='p-3 rounded-lg bg-green-50 border border-green-200 text-sm text-green-800' role='status'>
                                        Completa el pago con tarjeta en el formulario de Stripe. Si cambias la dirección o el carrito, tendrás que iniciar el pago de nuevo.
                                    </div>
                                )}

                                {/* Info de seguridad */}
                                <div className='mt-6 pt-6 border-t border-gray-200 space-y-3'>
                                    <div className='flex items-center gap-2 text-sm text-gray-600'>
                                        <span className='material-symbols-outlined text-green-600' style={{ fontSize: '20px' }}>
                                            verified_user
                                        </span>
                                        <span>Transacción segura y protegida</span>
                                    </div>
                                    <div className='flex items-center gap-2 text-sm text-gray-600'>
                                        <span className='material-symbols-outlined text-blue-600' style={{ fontSize: '20px' }}>
                                            local_shipping
                                        </span>
                                        <span>Envío gratis en 24-48h</span>
                                    </div>
                                    <div className='flex items-center gap-2 text-sm text-gray-600'>
                                        <span className='material-symbols-outlined text-primary' style={{ fontSize: '20px' }}>
                                            autorenew
                                        </span>
                                        <span>Devolución fácil en 30 días</span>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </form>
            </div>
        </Container>
    );
};

export default Checkout;
