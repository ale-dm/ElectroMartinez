import React, { useEffect, useRef, useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { useSelector, useDispatch } from 'react-redux';
import axios from 'axios';
import { toast } from 'react-toastify';
import Container from '../components/container/Container';
import { URLDevelopment } from '../helpers/URL';
import { removeOrderedItems } from '../data/reducers/cart';
import { paymentMethodLabel } from '../helpers/paymentMethodLabel';
import { FaExclamationTriangle } from 'react-icons/fa';

const PENDING_ORDER_STORAGE_KEY = 'pendingOrderToClear';
const POLL_INTERVAL_MS = 2000;

const OrderConfirmation = () => {
    const { orderId } = useParams();
    const navigate = useNavigate();
    const dispatch = useDispatch();
    const isAuth = useSelector(state => state.auth.isAuthenticated);
    const authLoading = useSelector(state => state.auth.loading);
    const [order, setOrder] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [canRetry, setCanRetry] = useState(false);
    const [reloadKey, setReloadKey] = useState(0);
    const [downloadingInvoice, setDownloadingInvoice] = useState(false);
    const clearedOrderRef = useRef(null);

    useEffect(() => {
        if (!authLoading && !isAuth) {
            navigate('/login');
        }
    }, [authLoading, isAuth, navigate]);

    useEffect(() => {
        if (!isAuth) return undefined;

        if (!orderId || orderId === 'undefined') {
            setOrder(null);
            setError('No se ha indicado ningún pedido.');
            setCanRetry(false);
            setLoading(false);
            return undefined;
        }

        let active = true;
        setLoading(true);
        setError('');
        setCanRetry(false);

        const fetchOrder = async () => {
            try {
                const res = await axios.get(`${URLDevelopment}/api/order/${orderId}`, {
                    headers: {
                        'x-auth-token': localStorage.getItem('token')
                    }
                });
                if (!active) return;
                setOrder(res.data);
            } catch (err) {
                if (!active) return;
                const status = err.response?.status;
                setOrder(null);
                if (status === 403) {
                    setError('No tienes permiso para ver este pedido.');
                } else if (status === 404) {
                    setError('Pedido no encontrado.');
                } else {
                    setError('No se ha podido cargar el pedido. Comprueba tu conexión e inténtalo de nuevo.');
                    setCanRetry(true);
                }
            } finally {
                if (active) setLoading(false);
            }
        };

        fetchOrder();
        return () => {
            active = false;
        };
    }, [isAuth, orderId, reloadKey]);

    // Mientras Stripe confirma el pago, se vuelve a leer el pedido hasta que cambie su estado.
    useEffect(() => {
        if (!isAuth || !order || order.paymentFlow !== 'stripe_checkout' || order.paymentStatus !== 'pendiente') {
            return undefined;
        }

        const timer = setInterval(async () => {
            try {
                const res = await axios.get(`${URLDevelopment}/api/order/${order._id}`, {
                    headers: {
                        'x-auth-token': localStorage.getItem('token')
                    }
                });
                setOrder((previous) => {
                    if (!previous || String(previous._id) !== String(res.data._id)) return previous;
                    return res.data;
                });
            } catch (err) {
                // Un fallo puntual de red no detiene la espera: se reintenta en el siguiente ciclo.
            }
        }, POLL_INTERVAL_MS);

        return () => clearInterval(timer);
    }, [isAuth, order?._id, order?.paymentFlow, order?.paymentStatus]);

    // Solo se quita del carrito lo comprado cuando el servidor confirma el pago.
    useEffect(() => {
        if (!order || order.paymentStatus !== 'pagado') return;
        if (clearedOrderRef.current === order._id) return;

        let pendingId = null;
        try {
            pendingId = sessionStorage.getItem(PENDING_ORDER_STORAGE_KEY);
        } catch (err) {
            pendingId = null;
        }
        if (pendingId && String(pendingId) === String(order._id)) {
            dispatch(removeOrderedItems(order.items));
            clearedOrderRef.current = order._id;
            try {
                sessionStorage.removeItem(PENDING_ORDER_STORAGE_KEY);
            } catch (err) {
                // El carrito ya se ha actualizado en memoria; no pasa nada si no se puede limpiar la marca.
            }
        }
    }, [order, dispatch]);

    const handleDownloadInvoice = async () => {
        if (!order) return;
        setDownloadingInvoice(true);
        try {
            const config = {
                headers: {
                    'x-auth-token': localStorage.getItem('token')
                },
                responseType: 'blob'
            };
            const res = await axios.get(`${URLDevelopment}/api/order/${order._id}/invoice`, config);

            const blob = new Blob([res.data], { type: 'application/pdf' });
            const url = window.URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `factura-${order.invoiceNumber || order.orderNumber}.pdf`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            window.URL.revokeObjectURL(url);

            toast.success('Factura descargada correctamente');
        } catch (error) {
            console.error('Error al descargar factura:', error);
            toast.error('Error al descargar la factura');
        } finally {
            setDownloadingInvoice(false);
        }
    };

    const getStatusColor = (status) => {
        const colors = {
            'pendiente': 'bg-yellow-100 text-yellow-800',
            'confirmado': 'bg-blue-100 text-blue-800',
            'procesando': 'bg-purple-100 text-purple-800',
            'enviado': 'bg-indigo-100 text-indigo-800',
            'entregado': 'bg-green-100 text-green-800',
            'cancelado': 'bg-red-100 text-red-800'
        };
        return colors[status] || 'bg-gray-100 text-gray-800';
    };

    if (loading || authLoading) {
        return (
            <Container>
                <div className='min-h-screen py-12 flex items-center justify-center px-4'>
                    <div className='text-center'>
                        <span className='material-symbols-outlined animate-spin text-primary' style={{fontSize: '60px'}}>
                            progress_activity
                        </span>
                        <p className='text-gray-600 mt-4 text-lg'>Cargando pedido...</p>
                    </div>
                </div>
            </Container>
        );
    }

    if (!order) {
        return (
            <Container>
                <div className='min-h-screen py-12 flex items-center justify-center px-4'>
                    <div className='text-center max-w-md'>
                        <span className='material-symbols-outlined text-red-400' style={{fontSize: '80px'}}>
                            error
                        </span>
                        <h2 className='text-2xl sm:text-3xl font-bold text-secondary mt-6 mb-4 break-words'>
                            {error || 'Pedido no encontrado'}
                        </h2>
                        {canRetry && (
                            <button
                                type='button'
                                onClick={() => setReloadKey((value) => value + 1)}
                                className='mb-4 inline-block bg-primary hover:bg-yellow-600 text-white font-bold py-3 px-8 rounded-lg transition-colors'
                            >
                                Reintentar
                            </button>
                        )}
                        <div className='flex flex-col sm:flex-row gap-3 justify-center mt-2'>
                            <Link
                                to='/dashboard/user'
                                className='bg-gray-200 hover:bg-gray-300 text-secondary font-bold py-3 px-6 rounded-lg transition-colors'
                            >
                                Mis Pedidos
                            </Link>
                            <Link
                                to='/shop'
                                className='bg-primary hover:bg-yellow-600 text-white font-bold py-3 px-6 rounded-lg transition-colors'
                            >
                                Volver a la Tienda
                            </Link>
                        </div>
                    </div>
                </div>
            </Container>
        );
    }

    if (order.paymentFlow === 'stripe_checkout' && order.paymentStatus === 'pendiente') {
        return (
            <Container>
                <div className='min-h-screen py-12 px-4'>
                    <div className='max-w-2xl mx-auto text-center'>
                        <div className='w-20 h-20 sm:w-24 sm:h-24 bg-yellow-100 rounded-full flex items-center justify-center mx-auto mb-6'>
                            <span className='material-symbols-outlined text-primary animate-spin' style={{fontSize: '56px'}}>
                                progress_activity
                            </span>
                        </div>
                        <h1 className='text-2xl sm:text-4xl font-bold text-secondary mb-3'>
                            Estamos confirmando tu pago
                        </h1>
                        <p className='text-gray-600 mb-6 break-words'>
                            Hemos recibido tu pedido {order.orderNumber} y estamos esperando el aviso de Stripe.
                            Esta página se actualiza sola en unos segundos.
                        </p>
                        <div className='bg-white rounded-lg shadow-lg p-4 sm:p-6 mb-6 text-left'>
                            <div className='flex flex-wrap justify-between gap-2'>
                                <span className='text-gray-600'>Número de pedido</span>
                                <span className='font-bold text-secondary'>{order.orderNumber}</span>
                            </div>
                            <div className='flex flex-wrap justify-between gap-2 mt-2'>
                                <span className='text-gray-600'>Total</span>
                                <span className='font-bold text-primary'>{order.totalPrice.toFixed(2)}€</span>
                            </div>
                            <div className='flex flex-wrap justify-between gap-2 mt-2'>
                                <span className='text-gray-600'>Estado</span>
                                <span className='font-semibold text-yellow-700'>Pendiente de confirmación</span>
                            </div>
                        </div>
                        <p className='text-sm text-gray-600 mb-6'>
                            Si abandonaste el pago, tu carrito se conserva y este pedido no se cobrará.
                        </p>
                        <div className='flex flex-col sm:flex-row gap-3 justify-center'>
                            <Link
                                to='/carrito'
                                className='bg-primary hover:bg-yellow-600 text-white font-bold py-3 px-6 rounded-lg transition-colors'
                            >
                                Volver al Carrito
                            </Link>
                            <Link
                                to='/shop'
                                className='bg-gray-200 hover:bg-gray-300 text-secondary font-bold py-3 px-6 rounded-lg transition-colors'
                            >
                                Seguir Comprando
                            </Link>
                        </div>
                    </div>
                </div>
            </Container>
        );
    }

    if (order.paymentFlow === 'stripe_checkout' && order.paymentStatus === 'rechazado') {
        return (
            <Container>
                <div className='min-h-screen py-12 px-4'>
                    <div className='max-w-2xl mx-auto text-center'>
                        <div className='w-20 h-20 sm:w-24 sm:h-24 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-6'>
                            <span className='material-symbols-outlined text-red-600' style={{fontSize: '56px'}}>
                                cancel
                            </span>
                        </div>
                        <h1 className='text-2xl sm:text-4xl font-bold text-secondary mb-3'>
                            El pago no se ha completado
                        </h1>
                        <p className='text-gray-600 mb-6 break-words'>
                            No se ha podido confirmar el pago del pedido {order.orderNumber}. No se ha cobrado nada y tu carrito se conserva.
                        </p>
                        <div className='bg-white rounded-lg shadow-lg p-4 sm:p-6 mb-6 text-left'>
                            <div className='flex flex-wrap justify-between gap-2'>
                                <span className='text-gray-600'>Número de pedido</span>
                                <span className='font-bold text-secondary'>{order.orderNumber}</span>
                            </div>
                            <div className='flex flex-wrap justify-between gap-2 mt-2'>
                                <span className='text-gray-600'>Estado del pago</span>
                                <span className='font-semibold text-red-700'>Rechazado</span>
                            </div>
                        </div>
                        <div className='flex flex-col sm:flex-row gap-3 justify-center'>
                            <Link
                                to='/carrito'
                                className='bg-primary hover:bg-yellow-600 text-white font-bold py-3 px-6 rounded-lg transition-colors'
                            >
                                Volver al Carrito
                            </Link>
                            <Link
                                to='/shop'
                                className='bg-gray-200 hover:bg-gray-300 text-secondary font-bold py-3 px-6 rounded-lg transition-colors'
                            >
                                Seguir Comprando
                            </Link>
                        </div>
                    </div>
                </div>
            </Container>
        );
    }

    const taxIncluded = Number(order.pricingVersion) >= 2;

    return (
        <Container>
            <div className='min-h-screen py-12'>
                {/* Header de confirmación */}
                <div className='bg-green-50 border-2 border-green-200 rounded-lg p-8 mb-8 text-center'>
                    <div className='inline-flex items-center justify-center w-20 h-20 bg-green-500 text-white rounded-full mb-4'>
                        <span className='material-symbols-outlined' style={{fontSize: '48px'}}>
                            check_circle
                        </span>
                    </div>
                    <h1 className='text-4xl font-bold text-secondary mb-2'>
                        ¡Pedido Realizado con Éxito!
                    </h1>
                    <p className='text-gray-700 text-lg mb-4'>
                        Gracias por tu compra. Tu pedido ha sido registrado correctamente.
                    </p>
                    <div className='inline-block bg-white px-6 py-3 rounded-lg shadow'>
                        <p className='text-sm text-gray-600 mb-1'>Número de Pedido</p>
                        <p className='text-2xl font-bold text-primary'>{order.orderNumber}</p>
                    </div>
                </div>

                <div className='grid grid-cols-1 lg:grid-cols-3 gap-8'>
                    {/* Detalles del pedido */}
                    <div className='lg:col-span-2 space-y-6'>
                        {/* Estado del pedido */}
                        <div className='bg-white rounded-lg shadow-lg p-6'>
                            <h2 className='text-2xl font-bold text-secondary mb-4 flex items-center gap-2'>
                                <span className='material-symbols-outlined'>info</span>
                                Estado del Pedido
                            </h2>
                            <div className='flex items-center gap-3'>
                                <span className={`px-4 py-2 rounded-full text-sm font-bold ${getStatusColor(order.orderStatus)}`}>
                                    {order.orderStatus.toUpperCase()}
                                </span>
                                <span className='text-gray-600'>
                                    Pedido realizado el {new Date(order.createdAt).toLocaleDateString('es-ES', {
                                        day: 'numeric',
                                        month: 'long',
                                        year: 'numeric',
                                        hour: '2-digit',
                                        minute: '2-digit'
                                    })}
                                </span>
                            </div>
                        </div>

                        {/* Productos */}
                        <div className='bg-white rounded-lg shadow-lg p-6'>
                            <h2 className='text-2xl font-bold text-secondary mb-4 flex items-center gap-2'>
                                <span className='material-symbols-outlined'>inventory_2</span>
                                Productos ({order.items.length})
                            </h2>
                            <div className='space-y-4'>
                                {order.items.map((item, index) => (
                                    <div key={index} className='flex gap-4 pb-4 border-b border-gray-200 last:border-0'>
                                        {item.image ? (
                                            <img
                                                src={item.image}
                                                alt={item.name}
                                                className='w-20 h-20 object-cover rounded-lg'
                                            />
                                        ) : (
                                            <div className='w-20 h-20 bg-gray-200 rounded-lg flex items-center justify-center'>
                                                <span className='material-symbols-outlined text-gray-400'>
                                                    inventory_2
                                                </span>
                                            </div>
                                        )}
                                        <div className='flex-1'>
                                            <h3 className='font-semibold text-secondary'>{item.name}</h3>
                                            <p className='text-sm text-gray-600 mt-1'>
                                                Cantidad: {item.quantity}
                                            </p>
                                            <p className='text-sm text-gray-600'>
                                                Precio unitario: {item.price.toFixed(2)}€
                                            </p>
                                        </div>
                                        <div className='text-right'>
                                            <p className='font-bold text-primary text-lg'>
                                                {(item.quantity * item.price).toFixed(2)}€
                                            </p>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Dirección de envío */}
                        <div className='bg-white rounded-lg shadow-lg p-6'>
                            <h2 className='text-2xl font-bold text-secondary mb-4 flex items-center gap-2'>
                                <span className='material-symbols-outlined'>local_shipping</span>
                                Dirección de Envío
                            </h2>
                            <div className='text-gray-700 space-y-2'>
                                <p className='font-semibold'>{order.shippingAddress.fullName}</p>
                                <p>{order.shippingAddress.address}</p>
                                <p>{order.shippingAddress.postalCode} - {order.shippingAddress.city}</p>
                                <p>{order.shippingAddress.country}</p>
                                <p className='flex items-center gap-2 mt-3'>
                                    <span className='material-symbols-outlined text-primary' style={{fontSize: '20px'}}>
                                        phone
                                    </span>
                                    {order.shippingAddress.phone}
                                </p>
                                <p className='flex items-center gap-2'>
                                    <span className='material-symbols-outlined text-primary' style={{fontSize: '20px'}}>
                                        email
                                    </span>
                                    {order.shippingAddress.email}
                                </p>
                                {order.shippingAddress.notes && (
                                    <div className='mt-4 p-3 bg-gray-50 rounded'>
                                        <p className='text-sm text-gray-600'>Notas:</p>
                                        <p className='text-sm'>{order.shippingAddress.notes}</p>
                                    </div>
                                )}
                            </div>
                        </div>

                        {/* Método de pago */}
                        <div className='bg-white rounded-lg shadow-lg p-6'>
                            <h2 className='text-2xl font-bold text-secondary mb-4 flex items-center gap-2'>
                                <span className='material-symbols-outlined'>payment</span>
                                Método de Pago
                            </h2>
                            <p className='text-gray-700 font-semibold'>
                                {paymentMethodLabel(order.paymentMethod)}
                            </p>
                            {order.paymentMethod === 'transferencia' && (
                                <div className='mt-4 p-4 bg-blue-50 border border-blue-200 rounded-lg'>
                                    <p className='font-semibold text-secondary mb-2'>
                                        Datos para realizar la transferencia:
                                    </p>
                                    <div className='space-y-1 text-sm text-gray-700'>
                                        <p><strong>Banco:</strong> Banco de Ejemplo (DEMO)</p>
                                        <p><strong>Titular:</strong> ElectroMartinez S.L. (DEMO)</p>
                                        <p><strong>IBAN:</strong> ES00 0000 0000 0000 0000 0000 (ficticio, no válido)</p>
                                        <p><strong>Concepto:</strong> {order.orderNumber}</p>
                                        <p className='mt-2 text-xs text-gray-600'>
                                            Datos de demostración: no son reales y no se debe transferir dinero.
                                        </p>
                                        <p className='mt-3 text-yellow-700 flex items-start gap-1.5'>
                                            <FaExclamationTriangle className='mt-0.5 flex-shrink-0' aria-hidden='true' />
                                            <span><strong>Importante:</strong> Incluye el número de pedido en el concepto</span>
                                        </p>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Resumen */}
                    <div className='lg:col-span-1'>
                        <div className='bg-white rounded-lg shadow-lg p-6 sticky top-4'>
                            <h2 className='text-2xl font-bold text-secondary mb-6'>
                                Resumen
                            </h2>
                            
                            {taxIncluded ? (
                                <div className='space-y-3 mb-6'>
                                    <div className='flex justify-between gap-2 text-gray-700'>
                                        <span>Subtotal</span>
                                        <span className='font-semibold'>{order.itemsPrice.toFixed(2)}€</span>
                                    </div>
                                    {order.discountAmount > 0 && (
                                        <div className='flex justify-between gap-2 text-green-600'>
                                            <span>Descuento{order.coupon?.code ? ` (${order.coupon.code})` : ''}</span>
                                            <span className='font-semibold'>-{order.discountAmount.toFixed(2)}€</span>
                                        </div>
                                    )}
                                    <div className='flex justify-between gap-2 text-gray-700'>
                                        <span>Base imponible</span>
                                        <span className='font-semibold'>{(order.totalPrice - order.taxPrice).toFixed(2)}€</span>
                                    </div>
                                    <div className='flex justify-between gap-2 text-gray-700'>
                                        <span>IVA (21% incluido)</span>
                                        <span className='font-semibold'>{order.taxPrice.toFixed(2)}€</span>
                                    </div>
                                    <div className='flex justify-between gap-2 text-gray-700'>
                                        <span>Envío</span>
                                        <span className='font-semibold text-green-600'>
                                            {order.shippingPrice === 0 ? 'GRATIS' : `${order.shippingPrice.toFixed(2)}€`}
                                        </span>
                                    </div>
                                    <div className='border-t border-gray-200 pt-3'>
                                        <div className='flex justify-between items-center gap-2'>
                                            <span className='text-xl font-bold text-secondary'>Total</span>
                                            <span className='text-2xl sm:text-3xl font-bold text-primary'>
                                                {order.totalPrice.toFixed(2)}€
                                            </span>
                                        </div>
                                        <p className='text-xs text-gray-500 mt-1'>IVA incluido</p>
                                    </div>
                                </div>
                            ) : (
                                <div className='space-y-3 mb-6'>
                                    <div className='flex justify-between text-gray-700'>
                                        <span>Subtotal</span>
                                        <span className='font-semibold'>{order.itemsPrice.toFixed(2)}€</span>
                                    </div>
                                    <div className='flex justify-between text-gray-700'>
                                        <span>IVA</span>
                                        <span className='font-semibold'>{order.taxPrice.toFixed(2)}€</span>
                                    </div>
                                    <div className='flex justify-between text-gray-700'>
                                        <span>Envío</span>
                                        <span className='font-semibold text-green-600'>
                                            {order.shippingPrice === 0 ? 'GRATIS' : `${order.shippingPrice.toFixed(2)}€`}
                                        </span>
                                    </div>
                                    <div className='border-t border-gray-200 pt-3'>
                                        <div className='flex justify-between items-center'>
                                            <span className='text-xl font-bold text-secondary'>Total</span>
                                            <span className='text-3xl font-bold text-primary'>
                                                {order.totalPrice.toFixed(2)}€
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Próximos pasos */}
                            <div className='mb-6 p-4 bg-gray-50 rounded-lg'>
                                <h3 className='font-bold text-secondary mb-3'>Próximos pasos:</h3>
                                <ol className='space-y-2 text-sm text-gray-700'>
                                    <li className='flex items-start gap-2'>
                                        <span className='text-primary font-bold'>1.</span>
                                        <span>Recibirás un email de confirmación</span>
                                    </li>
                                    <li className='flex items-start gap-2'>
                                        <span className='text-primary font-bold'>2.</span>
                                        <span>Procesaremos tu pedido en 24h</span>
                                    </li>
                                    <li className='flex items-start gap-2'>
                                        <span className='text-primary font-bold'>3.</span>
                                        <span>Te enviaremos el número de seguimiento</span>
                                    </li>
                                    <li className='flex items-start gap-2'>
                                        <span className='text-primary font-bold'>4.</span>
                                        <span>Recibirás tu pedido en 24-48h</span>
                                    </li>
                                </ol>
                            </div>

                            {/* Botones */}
                            <div className='space-y-3'>
                                <Link
                                    to='/shop'
                                    className='block w-full bg-primary hover:bg-yellow-600 text-white font-bold py-3 px-6 rounded-lg text-center transition-colors'
                                >
                                    Seguir Comprando
                                </Link>
                                <button
                                    onClick={handleDownloadInvoice}
                                    disabled={downloadingInvoice}
                                    className='w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold py-3 px-6 rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50'
                                >
                                    <span className='material-symbols-outlined'>
                                        {downloadingInvoice ? 'progress_activity' : 'description'}
                                    </span>
                                    {downloadingInvoice ? 'Descargando...' : 'Descargar Factura'}
                                </button>
                                <button
                                    onClick={() => window.print()}
                                    className='w-full bg-gray-200 hover:bg-gray-300 text-secondary font-bold py-3 px-6 rounded-lg transition-colors flex items-center justify-center gap-2'
                                >
                                    <span className='material-symbols-outlined'>print</span>
                                    Imprimir Pedido
                                </button>
                            </div>

                            {/* Ayuda */}
                            <div className='mt-6 pt-6 border-t border-gray-200 text-center'>
                                <p className='text-sm text-gray-600 mb-2'>
                                    ¿Necesitas ayuda?
                                </p>
                                <p className='text-sm font-semibold text-secondary'>
                                    info@example.com
                                </p>
                                <p className='text-sm font-semibold text-secondary'>
                                    644 956 908
                                </p>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </Container>
    );
};

export default OrderConfirmation;
