import React, { useState, useEffect, useRef } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import axios from 'axios';
import { loadStripe } from '@stripe/stripe-js';
import { Elements } from '@stripe/react-stripe-js';
import { FaCcVisa, FaCcMastercard, FaApplePay, FaGooglePay, FaPaypal } from 'react-icons/fa';
import { SiRevolut } from 'react-icons/si';
import Container from '../components/container/Container';
import { selectCartItems, clearCart } from '../data/reducers/cart';
import { URLDevelopment } from '../helpers/URL';
import { STRIPE_PUBLISHABLE_KEY } from '../config/stripe';
import StripeCheckoutForm from '../components/StripeCheckoutForm';
import useCartQuote from '../helpers/useCartQuote';

// Inicializar Stripe
const stripePromise = loadStripe(STRIPE_PUBLISHABLE_KEY);

const Checkout = () => {
    const dispatch = useDispatch();
    const navigate = useNavigate();
    const items = useSelector(selectCartItems);
    const isAuth = useSelector(state => state.auth.isAuthenticated);
    const user = useSelector(state => state.auth.user);

    const [loading, setLoading] = useState(false);
    const [couponCode, setCouponCode] = useState('');
    const [appliedCouponCode, setAppliedCouponCode] = useState('');
    const [validatingCoupon, setValidatingCoupon] = useState(false);
    const pendingCouponRef = useRef(null);
    const [clientSecret, setClientSecret] = useState('');
    const [intentAmountCents, setIntentAmountCents] = useState(null);
    const [selectedPaymentType, setSelectedPaymentType] = useState(''); // 'card', 'paypal', 'revolut_pay', 'google_pay', 'apple_pay'
    const [formData, setFormData] = useState({
        fullName: user?.name || '',
        email: user?.email || '',
        phone: '',
        address: '',
        city: '',
        postalCode: '',
        country: 'España',
        notes: '',
        paymentMethod: 'stripe'
    });

    const { quote, loading: quoteLoading, error: quoteError, changes, retry } = useCartQuote(items, appliedCouponCode);
    const couponApplied = Boolean(quote?.coupon?.applied);
    const quoteReady = Boolean(quote && !quoteError && !quoteLoading);
    const lineByProduct = new Map((quote?.lines || []).map((line) => [String(line.product), line]));
    const changedNames = [...new Set(changes.map((change) => change.name).filter(Boolean))];
    const total = quote?.totalPrice ?? 0;
    const belowStripeMinimum = Boolean(quote && quote.totalCents < quote.stripeMinimumCents);
    const canPayWithStripe = quoteReady && !belowStripeMinimum;
    const itemsKey = items.map((item) => `${item._id}:${item.quantity}`).join('|');

    // Estado más reciente para los callbacks asíncronos del formulario de pago
    const latestRef = useRef({});
    latestRef.current = {
        items,
        formData,
        couponCode: appliedCouponCode || undefined,
        quote,
        intentAmountCents
    };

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

    // Crear Payment Intent cuando se selecciona un método de pago de Stripe, con el total del servidor
    useEffect(() => {
        if (!selectedPaymentType || !isAuth || !quoteReady || !quote || belowStripeMinimum) {
            setClientSecret('');
            setIntentAmountCents(null);
            return undefined;
        }

        let active = true;
        const createPaymentIntent = async () => {
            setClientSecret('');
            setIntentAmountCents(null);
            try {
                const response = await axios.post(
                    `${URLDevelopment}/api/stripe/create-payment-intent`,
                    {
                        items: items.map((item) => ({ product: item._id, quantity: item.quantity })),
                        couponCode: couponApplied ? quote.coupon.code : undefined,
                        paymentMethodType: selectedPaymentType,
                        expectedTotal: quote.totalPrice
                    },
                    {
                        headers: { 'x-auth-token': localStorage.getItem('token') }
                    }
                );
                if (!active) return;
                const amountCents = response.data.amount ?? response.data.breakdown?.totalCents ?? null;
                setClientSecret(response.data.clientSecret);
                setIntentAmountCents(Number.isInteger(amountCents) ? amountCents : null);
            } catch (error) {
                if (!active) return;
                const data = error.response?.data;
                toast.error(data?.msg || 'Error al inicializar el pago');
                setClientSecret('');
                setIntentAmountCents(null);
                if (data?.code === 'TOTAL_CHANGED') {
                    retry();
                }
            }
        };

        createPaymentIntent();
        return () => {
            active = false;
        };
    }, [
        selectedPaymentType,
        isAuth,
        quoteReady,
        quote?.totalCents,
        quote?.discountAmountCents,
        couponApplied,
        quote?.coupon?.code,
        itemsKey,
        belowStripeMinimum,
        retry
    ]);

    const handleChange = (e) => {
        setFormData({
            ...formData,
            [e.target.name]: e.target.value
        });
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
        if (!email.trim() || !/\S+@\S+\.\S+/.test(email)) {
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

    const handleSubmit = async (e) => {
        e.preventDefault();

        if (!isAuth) {
            toast.error('Debes iniciar sesión para realizar un pedido');
            navigate('/login');
            return;
        }

        if (items.length === 0) {
            toast.error('El carrito está vacío');
            navigate('/carrito');
            return;
        }

        if (!validateForm()) {
            return;
        }

        if (!quoteReady || !quote) {
            toast.error(quoteError || 'No se ha podido calcular el total. Inténtalo de nuevo antes de pagar.');
            return;
        }

        if (selectedPaymentType && belowStripeMinimum) {
            toast.error(`El importe total (${total.toFixed(2)}€) es inferior al mínimo que admite Stripe (0,50€).`);
            return;
        }

        // Si el método de pago es tarjeta, no procesar aquí
        // El formulario de Stripe manejará el pago
        if (formData.paymentMethod === 'tarjeta') {
            e.stopPropagation();
            return; // El StripeCheckoutForm manejará la lógica
        }

        // Para otros métodos de pago, crear pedido directamente
        await createOrder();
    };

    // Justo antes de confirmar un pago, comprueba contra el servidor que el total no ha cambiado
    const verifyBeforePayment = async (amountCents) => {
        const snapshot = latestRef.current || {};
        const currentItems = Array.isArray(snapshot.items) ? snapshot.items : [];

        if (!Number.isInteger(amountCents) || currentItems.length === 0) {
            retry();
            throw new Error('No se ha podido comprobar el importe del pago. Vuelve a intentarlo.');
        }

        let fresh;
        try {
            const payload = {
                items: currentItems.map((item) => ({ product: item._id, quantity: item.quantity }))
            };
            if (snapshot.couponCode) {
                payload.couponCode = snapshot.couponCode;
            }
            const response = await axios.post(`${URLDevelopment}/api/order/quote`, payload);
            fresh = response.data;
        } catch (error) {
            const message = error.response?.data?.msg
                || 'No se ha podido comprobar el total. Comprueba tu conexión antes de pagar.';
            retry();
            throw new Error(message);
        }

        if (!fresh || fresh.totalCents !== amountCents) {
            retry();
            throw new Error('Los precios o las existencias han cambiado. Revisa el resumen antes de pagar.');
        }

        return true;
    };

    const createOrder = async (paymentMethodId = null, options = {}) => {
        const { paymentConfirmed = false, paidAmountCents = null } = options;
        const snapshot = latestRef.current || {};
        const currentItems = Array.isArray(snapshot.items) ? snapshot.items : [];
        const currentFormData = snapshot.formData || formData;
        const currentQuote = snapshot.quote;

        if (!paymentConfirmed && (!quoteReady || !quote)) {
            const message = quoteError || 'No se ha podido calcular el total. Inténtalo de nuevo antes de pagar.';
            toast.error(message);
            throw new Error(message);
        }

        if (currentItems.length === 0) {
            const message = 'El carrito está vacío';
            toast.error(message);
            throw new Error(message);
        }

        const expectedTotalCents = paymentConfirmed
            ? (Number.isInteger(paidAmountCents) ? paidAmountCents : snapshot.intentAmountCents ?? currentQuote?.totalCents ?? null)
            : currentQuote?.totalCents ?? null;
        const expectedTotal = expectedTotalCents !== null ? expectedTotalCents / 100 : undefined;

        setLoading(true);

        try {
            const orderData = {
                items: currentItems.map(item => ({
                    product: item._id,
                    quantity: item.quantity
                })),
                shippingAddress: {
                    fullName: currentFormData.fullName,
                    address: currentFormData.address,
                    city: currentFormData.city,
                    postalCode: currentFormData.postalCode,
                    country: currentFormData.country,
                    phone: currentFormData.phone,
                    email: currentFormData.email,
                    notes: currentFormData.notes
                },
                paymentMethod: currentFormData.paymentMethod,
                stripePaymentMethodId: paymentMethodId, // ID del método de pago de Stripe si aplica
                couponCode: snapshot.couponCode,
                expectedTotal
            };

            const config = {
                headers: {
                    'Content-Type': 'application/json',
                    'x-auth-token': localStorage.getItem('token')
                }
            };

            const res = await axios.post(`${URLDevelopment}/api/order`, orderData, config);

            // Limpiar carrito
            dispatch(clearCart());

            toast.success('¡Pedido realizado con éxito!');
            
            // Redirigir a página de confirmación
            navigate(`/pedido-confirmado/${res.data._id}`);
        } catch (error) {
            const data = error.response?.data;
            const errorMsg = data?.msg || 'Error al procesar el pedido';
            toast.error(errorMsg);
            if (data?.code === 'TOTAL_CHANGED') {
                retry();
            }
            throw error instanceof Error ? error : new Error(errorMsg);
        } finally {
            setLoading(false);
        }
    };

    // Handler para cuando el pago con Stripe es exitoso
    const handleStripeSuccess = async (paymentMethod) => {
        // Validar formulario antes de procesar pago
        if (!validateForm()) {
            throw new Error('Por favor completa todos los campos del formulario');
        }

        const paidAmountCents = Number.isInteger(paymentMethod?.amountCents)
            ? paymentMethod.amountCents
            : null;
        await createOrder(paymentMethod?.id, { paymentConfirmed: true, paidAmountCents });
    };

    // Redirigir si el carrito está vacío
    if (items.length === 0) {
        return (
            <Container>
                <div className='min-h-screen py-12'>
                    <div className='text-center py-20'>
                        <span className='material-symbols-outlined text-gray-300' style={{fontSize: '120px'}}>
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
            <div className='min-h-screen py-12'>
                {/* Header */}
                <div className='mb-8'>
                    <h1 className='text-4xl font-bold text-secondary mb-2 flex items-center gap-3'>
                        <span className='material-symbols-outlined' style={{fontSize: '40px'}}>shopping_bag</span>
                        Finalizar Pedido
                    </h1>
                    <p className='text-gray-600'>
                        Completa la información de envío para procesar tu pedido
                    </p>
                </div>

                <form onSubmit={handleSubmit}>
                    <div className='grid grid-cols-1 lg:grid-cols-3 gap-8'>
                        {/* Formulario de envío */}
                        <div className='lg:col-span-2 space-y-6'>
                            {/* Datos personales */}
                            <div className='bg-white rounded-lg shadow-lg p-6'>
                                <h2 className='text-2xl font-bold text-secondary mb-6 flex items-center gap-2'>
                                    <span className='material-symbols-outlined'>person</span>
                                    Datos Personales
                                </h2>
                                
                                <div className='grid grid-cols-1 md:grid-cols-2 gap-4'>
                                    <div>
                                        <label className='block text-sm font-medium text-gray-700 mb-2'>
                                            Nombre Completo *
                                        </label>
                                        <input
                                            type='text'
                                            name='fullName'
                                            value={formData.fullName}
                                            onChange={handleChange}
                                            className='w-full px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                            required
                                        />
                                    </div>
                                    <div>
                                        <label className='block text-sm font-medium text-gray-700 mb-2'>
                                            Email *
                                        </label>
                                        <input
                                            type='email'
                                            name='email'
                                            value={formData.email}
                                            onChange={handleChange}
                                            className='w-full px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                            required
                                        />
                                    </div>
                                    <div className='md:col-span-2'>
                                        <label className='block text-sm font-medium text-gray-700 mb-2'>
                                            Teléfono *
                                        </label>
                                        <input
                                            type='tel'
                                            name='phone'
                                            value={formData.phone}
                                            onChange={handleChange}
                                            placeholder='+34 600 000 000'
                                            className='w-full px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                            required
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Dirección de envío */}
                            <div className='bg-white rounded-lg shadow-lg p-6'>
                                <h2 className='text-2xl font-bold text-secondary mb-6 flex items-center gap-2'>
                                    <span className='material-symbols-outlined'>local_shipping</span>
                                    Dirección de Envío
                                </h2>
                                
                                <div className='space-y-4'>
                                    <div>
                                        <label className='block text-sm font-medium text-gray-700 mb-2'>
                                            Dirección *
                                        </label>
                                        <input
                                            type='text'
                                            name='address'
                                            value={formData.address}
                                            onChange={handleChange}
                                            placeholder='Calle, número, piso, puerta...'
                                            className='w-full px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                            required
                                        />
                                    </div>
                                    <div className='grid grid-cols-1 md:grid-cols-3 gap-4'>
                                        <div>
                                            <label className='block text-sm font-medium text-gray-700 mb-2'>
                                                Ciudad *
                                            </label>
                                            <input
                                                type='text'
                                                name='city'
                                                value={formData.city}
                                                onChange={handleChange}
                                                className='w-full px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                                required
                                            />
                                        </div>
                                        <div>
                                            <label className='block text-sm font-medium text-gray-700 mb-2'>
                                                Código Postal *
                                            </label>
                                            <input
                                                type='text'
                                                name='postalCode'
                                                value={formData.postalCode}
                                                onChange={handleChange}
                                                placeholder='28001'
                                                className='w-full px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                                                required
                                            />
                                        </div>
                                        <div>
                                            <label className='block text-sm font-medium text-gray-700 mb-2'>
                                                País *
                                            </label>
                                            <input
                                                type='text'
                                                name='country'
                                                value={formData.country}
                                                onChange={handleChange}
                                                className='w-full px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none bg-gray-50'
                                                readOnly
                                            />
                                        </div>
                                    </div>
                                    <div>
                                        <label className='block text-sm font-medium text-gray-700 mb-2'>
                                            Notas adicionales (opcional)
                                        </label>
                                        <textarea
                                            name='notes'
                                            value={formData.notes}
                                            onChange={handleChange}
                                            rows='3'
                                            placeholder='Instrucciones de entrega, horarios preferidos, etc.'
                                            className='w-full px-4 py-3 border border-gray-300 rounded-lg focus:border-primary focus:outline-none resize-none'
                                        />
                                    </div>
                                </div>
                            </div>

                            {/* Método de pago */}
                            <div className='bg-white rounded-lg shadow-lg p-6'>
                                <h2 className='text-2xl font-bold text-secondary mb-6 flex items-center gap-2'>
                                    <span className='material-symbols-outlined'>payment</span>
                                    Método de Pago
                                </h2>
                                
                                <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4'>
                                    {/* Tarjeta de Crédito/Débito */}
                                    <button
                                        type='button'
                                        onClick={() => setSelectedPaymentType('card')}
                                        className={`p-6 border-2 rounded-lg font-semibold transition-all flex flex-col items-center justify-center gap-3 ${
                                            selectedPaymentType === 'card'
                                                ? 'border-primary bg-yellow-50 text-primary shadow-md'
                                                : 'border-gray-200 hover:border-gray-300 text-gray-700 hover:shadow-sm'
                                        }`}
                                    >
                                        <div className='flex gap-2'>
                                            <FaCcVisa className='text-4xl text-blue-700' />
                                            <FaCcMastercard className='text-4xl text-orange-500' />
                                        </div>
                                        <span>Tarjeta</span>
                                    </button>

                                    {/* Apple Pay */}
                                    <button
                                        type='button'
                                        onClick={() => setSelectedPaymentType('apple_pay')}
                                        className={`p-6 border-2 rounded-lg font-semibold transition-all flex flex-col items-center justify-center gap-3 ${
                                            selectedPaymentType === 'apple_pay'
                                                ? 'border-black bg-gray-100 text-black shadow-md'
                                                : 'border-gray-200 hover:border-gray-300 text-gray-700 hover:shadow-sm'
                                        }`}
                                    >
                                        <FaApplePay className='text-5xl text-black' />
                                        <span>Apple Pay</span>
                                    </button>

                                    {/* Google Pay */}
                                    <button
                                        type='button'
                                        onClick={() => setSelectedPaymentType('google_pay')}
                                        className={`p-6 border-2 rounded-lg font-semibold transition-all flex flex-col items-center justify-center gap-3 ${
                                            selectedPaymentType === 'google_pay'
                                                ? 'border-blue-500 bg-blue-50 text-blue-600 shadow-md'
                                                : 'border-gray-200 hover:border-gray-300 text-gray-700 hover:shadow-sm'
                                        }`}
                                    >
                                        <FaGooglePay className='text-5xl' />
                                        <span>Google Pay</span>
                                    </button>

                                    {/* PayPal */}
                                    <button
                                        type='button'
                                        onClick={() => setSelectedPaymentType('paypal')}
                                        className={`p-6 border-2 rounded-lg font-semibold transition-all flex flex-col items-center justify-center gap-3 ${
                                            selectedPaymentType === 'paypal'
                                                ? 'border-blue-600 bg-blue-50 text-blue-600 shadow-md'
                                                : 'border-gray-200 hover:border-gray-300 text-gray-700 hover:shadow-sm'
                                        }`}
                                    >
                                        <FaPaypal className='text-5xl text-blue-600' />
                                        <span>PayPal</span>
                                    </button>

                                    {/* Revolut Pay */}
                                    <button
                                        type='button'
                                        onClick={() => setSelectedPaymentType('revolut_pay')}
                                        className={`p-6 border-2 rounded-lg font-semibold transition-all flex flex-col items-center justify-center gap-3 ${
                                            selectedPaymentType === 'revolut_pay'
                                                ? 'border-purple-500 bg-purple-50 text-purple-600 shadow-md'
                                                : 'border-gray-200 hover:border-gray-300 text-gray-700 hover:shadow-sm'
                                        }`}
                                    >
                                        <SiRevolut className='text-5xl text-black' />
                                        <span>Revolut Pay</span>
                                    </button>
                                </div>

                                {/* Formulario de Stripe - Solo se muestra si hay clientSecret */}
                                {selectedPaymentType && quoteReady && canPayWithStripe && clientSecret && intentAmountCents != null && (
                                    <div className='mt-6 p-6 bg-gray-50 rounded-lg'>
                                        <Elements 
                                            stripe={stripePromise} 
                                            options={{
                                                clientSecret,
                                                appearance: {
                                                    theme: 'stripe',
                                                    variables: {
                                                        colorPrimary: '#eab308',
                                                        colorBackground: '#ffffff',
                                                        colorText: '#2d2d2d',
                                                        colorDanger: '#ef4444',
                                                        fontFamily: 'system-ui, sans-serif',
                                                        borderRadius: '8px'
                                                    }
                                                },
                                                locale: 'es'
                                            }}
                                        >
                                            <StripeCheckoutForm
                                                amount={total}
                                                amountCents={intentAmountCents}
                                                paymentMethodType={selectedPaymentType}
                                                clientSecret={clientSecret}
                                                onBeforePayment={verifyBeforePayment}
                                                onSuccess={handleStripeSuccess}
                                                onError={(error) => {
                                                    console.error('Error en Stripe:', error);
                                                }}
                                            />
                                        </Elements>
                                    </div>
                                )}

                                {selectedPaymentType && !quoteReady && (
                                    <div className='mt-6 p-6 bg-gray-50 rounded-lg text-center text-gray-600' role='status'>
                                        {quoteError || 'Calculando el total antes de preparar el pago...'}
                                    </div>
                                )}

                                {selectedPaymentType && quoteReady && belowStripeMinimum && (
                                    <div className='mt-6 p-6 bg-yellow-50 border border-yellow-300 rounded-lg text-sm text-yellow-800' role='alert'>
                                        El importe total ({total.toFixed(2)}€) es inferior al mínimo que admite Stripe (0,50€).
                                        Quita el cupón o elige otro método de pago.
                                    </div>
                                )}

                                {selectedPaymentType && quoteReady && canPayWithStripe && (!clientSecret || intentAmountCents == null) && (
                                    <div className='mt-6 p-6 bg-gray-50 rounded-lg flex items-center justify-center'>
                                        <span className='material-symbols-outlined animate-spin mr-2'>progress_activity</span>
                                        <span>Preparando método de pago...</span>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Resumen del pedido */}
                        <div className='lg:col-span-1'>
                            <div className='bg-white rounded-lg shadow-lg p-6 sticky top-4'>
                                <h2 className='text-2xl font-bold text-secondary mb-6'>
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
                                                    className='w-16 h-16 object-cover rounded-lg'
                                                />
                                            ) : (
                                                <div className='w-16 h-16 bg-gray-200 rounded-lg flex items-center justify-center'>
                                                    <span className='material-symbols-outlined text-gray-400 text-sm'>
                                                        inventory_2
                                                    </span>
                                                </div>
                                            )}
                                            <div className='flex-1 min-w-0'>
                                                <p className='font-semibold text-sm truncate'>{item.name}</p>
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
                                                    onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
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
                                        <p className='mb-2'>{quoteError}</p>
                                        <button
                                            type='button'
                                            onClick={retry}
                                            className='px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded font-semibold'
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

                                {/* Botón de confirmar - Solo se muestra si NO es pago con tarjeta (Stripe maneja su propio botón) */}
                                {formData.paymentMethod !== 'tarjeta' && (
                                    <button
                                        type='submit'
                                        disabled={loading || quoteLoading || !quoteReady || (Boolean(selectedPaymentType) && belowStripeMinimum)}
                                        className='w-full bg-primary hover:bg-yellow-600 text-white font-bold py-4 px-6 rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed'
                                    >
                                        {loading ? (
                                            <>
                                                <span className='material-symbols-outlined animate-spin'>progress_activity</span>
                                                Procesando...
                                            </>
                                        ) : (
                                            <>
                                                <span className='material-symbols-outlined'>check_circle</span>
                                                Confirmar Pedido
                                            </>
                                        )}
                                    </button>
                                )}

                                {/* Info de seguridad */}
                                <div className='mt-6 pt-6 border-t border-gray-200 space-y-3'>
                                    <div className='flex items-center gap-2 text-sm text-gray-600'>
                                        <span className='material-symbols-outlined text-green-600' style={{fontSize: '20px'}}>
                                            verified_user
                                        </span>
                                        <span>Transacción segura y protegida</span>
                                    </div>
                                    <div className='flex items-center gap-2 text-sm text-gray-600'>
                                        <span className='material-symbols-outlined text-blue-600' style={{fontSize: '20px'}}>
                                            local_shipping
                                        </span>
                                        <span>Envío gratis en 24-48h</span>
                                    </div>
                                    <div className='flex items-center gap-2 text-sm text-gray-600'>
                                        <span className='material-symbols-outlined text-primary' style={{fontSize: '20px'}}>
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
