import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { paymentMethodLabel } from '../../helpers/paymentMethodLabel';
import { displayPaymentStatus } from '../../helpers/paymentStatusDisplay';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import axios from 'axios';
import { URLDevelopment } from '../../helpers/URL';
import AdminSidebar from '../../components/admin/AdminSidebar';
import Breadcrumbs from '../../components/admin/Breadcrumbs';
import AdminTable, { sortingFns } from '../../components/admin/AdminTable';

const toFiniteNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

const toDateValue = (value) => {
    if (!value) return null;
    const time = new Date(value).getTime();
    return Number.isFinite(time) ? time : null;
};

const AdminOrders = () => {
    const navigate = useNavigate();
    const [orders, setOrders] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(false);
    const requestSeq = useRef(0);
    const activeController = useRef(null);
    const [filters, setFilters] = useState({
        status: '',
        paymentStatus: '',
        paymentMethod: ''
    });

    const fetchOrders = useCallback(async () => {
        const requestId = ++requestSeq.current;
        if (activeController.current) activeController.current.abort();
        const controller = new AbortController();
        activeController.current = controller;
        setError(false);

        try {
            const res = await axios.get(`${URLDevelopment}/api/order`, {
                headers: {
                    'x-auth-token': localStorage.getItem('token')
                },
                signal: controller.signal
            });
            if (requestId !== requestSeq.current) return;
            setOrders(Array.isArray(res.data) ? res.data : []);
        } catch (err) {
            if (controller.signal.aborted || requestId !== requestSeq.current) return;
            if (axios.isCancel?.(err) || err?.code === 'ERR_CANCELED') return;
            console.error('Error al cargar pedidos:', err);
            setError(true);
            toast.error('Error al cargar pedidos');
        } finally {
            if (requestId === requestSeq.current) {
                setLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        fetchOrders();
        return () => {
            requestSeq.current++;
            activeController.current?.abort();
        };
    }, [fetchOrders]);

    const handleStatusChange = useCallback(async (orderId, newStatus) => {
        try {
            const config = {
                headers: {
                    'Content-Type': 'application/json',
                    'x-auth-token': localStorage.getItem('token')
                }
            };
            const res = await axios.put(
                `${URLDevelopment}/api/order/${orderId}/status`,
                { orderStatus: newStatus },
                config
            );
            const warning = res.data?.warning;
            if (res.data?.refundPending) {
                toast.info(warning || 'El reembolso está pendiente de confirmación en Stripe');
            } else if (warning) {
                toast.warning(warning);
            } else {
                toast.success('Estado actualizado correctamente');
            }
            await fetchOrders();
        } catch (err) {
            console.error('Error al actualizar estado:', err);
            toast.error(err.response?.data?.msg || 'Error al actualizar estado');
        }
    }, [fetchOrders]);

    const handleFilterChange = (e) => {
        setFilters({
            ...filters,
            [e.target.name]: e.target.value
        });
    };

    const filteredOrders = useMemo(() => {
        return orders.filter((order) => {
            const matchStatus = !filters.status || order?.orderStatus === filters.status;
            const matchPaymentStatus = !filters.paymentStatus || displayPaymentStatus(order) === filters.paymentStatus;
            const matchPaymentMethod = !filters.paymentMethod || order?.paymentMethod === filters.paymentMethod;

            return matchStatus && matchPaymentStatus && matchPaymentMethod;
        });
    }, [orders, filters]);

    const filtersKey = useMemo(
        () => [filters.status, filters.paymentStatus, filters.paymentMethod].join('|'),
        [filters]
    );

    const getPaymentBadge = (status) => {
        const config = {
            pendiente: { bg: 'bg-orange-100', text: 'text-orange-800', label: 'Pendiente' },
            pagado: { bg: 'bg-green-100', text: 'text-green-800', label: 'Pagado' },
            rechazado: { bg: 'bg-red-100', text: 'text-red-800', label: 'Rechazado' },
            reembolsado: { bg: 'bg-blue-100', text: 'text-blue-800', label: 'Reembolsado' }
        };
        const paymentConfig = config[status] || config.pendiente;
        return (
            <span className={`px-3 py-1 rounded-full text-xs font-semibold ${paymentConfig.bg} ${paymentConfig.text}`}>
                {paymentConfig.label}
            </span>
        );
    };

    const formatDate = (date) => {
        if (!date) return '—';
        const parsed = new Date(date);
        if (Number.isNaN(parsed.getTime())) return '—';
        return parsed.toLocaleDateString('es-ES', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    };

    const columns = useMemo(() => [
        {
            id: 'orderNumber',
            header: 'Pedido',
            accessorFn: (order) => order?.orderNumber ?? '',
            sortingFn: sortingFns.text,
            cell: ({ row }) => {
                const order = row.original;
                return (
                    <div>
                        <p className='font-semibold text-secondary text-base'>{order?.orderNumber || '—'}</p>
                        <p className='text-sm text-gray-500'>{paymentMethodLabel(order?.paymentMethod)}</p>
                    </div>
                );
            }
        },
        {
            id: 'customer',
            header: 'Cliente',
            accessorFn: (order) => order?.user?.name ?? order?.user?.email ?? '',
            sortingFn: sortingFns.text,
            cell: ({ row }) => {
                const order = row.original;
                return (
                    <div>
                        <p className='font-medium text-base'>{order?.user?.name || 'N/A'}</p>
                        <p className='text-xs text-gray-500'>{order?.user?.email || 'N/A'}</p>
                    </div>
                );
            }
        },
        {
            id: 'createdAt',
            header: 'Fecha',
            accessorFn: (order) => toDateValue(order?.createdAt),
            sortingFn: sortingFns.number,
            cell: ({ row }) => (
                <span className='text-sm text-gray-700'>
                    {formatDate(row.original?.createdAt)}
                </span>
            )
        },
        {
            id: 'totalPrice',
            header: 'Total',
            accessorFn: (order) => toFiniteNumber(order?.totalPrice),
            sortingFn: sortingFns.number,
            cell: ({ row }) => {
                const order = row.original;
                const total = toFiniteNumber(order?.totalPrice);
                const itemCount = Array.isArray(order?.items) ? order.items.length : 0;
                return (
                    <div>
                        <p className='font-semibold text-primary text-base'>
                            {total === null ? '—' : `${total.toFixed(2)}€`}
                        </p>
                        <p className='text-sm text-gray-500'>
                            {itemCount} {itemCount === 1 ? 'producto' : 'productos'}
                        </p>
                    </div>
                );
            }
        },
        {
            id: 'paymentStatus',
            header: 'Pago',
            accessorFn: (order) => displayPaymentStatus(order) ?? '',
            sortingFn: sortingFns.text,
            cell: ({ row }) => getPaymentBadge(displayPaymentStatus(row.original))
        },
        {
            id: 'orderStatus',
            header: 'Estado',
            accessorFn: (order) => order?.orderStatus ?? '',
            sortingFn: sortingFns.text,
            cell: ({ row }) => {
                const order = row.original;
                const statusLabels = {
                    pendiente: 'Pendiente',
                    confirmado: 'Confirmado',
                    procesando: 'Procesando',
                    enviado: 'Enviado',
                    entregado: 'Entregado',
                    cancelado: 'Cancelado'
                };
                if (order?.orderStatus === 'cancelado' || order?.refundPending || order?.refundInProgress) {
                    return (
                        <div>
                            <span className='text-sm font-semibold text-secondary'>
                                {statusLabels[order?.orderStatus] || order?.orderStatus || 'Pendiente'}
                            </span>
                            <p className='text-xs text-gray-500'>
                                {order?.orderStatus === 'cancelado'
                                    ? 'No se puede reactivar'
                                    : (order?.refundPending
                                        ? 'Reembolso pendiente en Stripe'
                                        : 'Operación en curso')}
                            </p>
                        </div>
                    );
                }
                return (
                    <select
                        value={order?.orderStatus || 'pendiente'}
                        onChange={(e) => handleStatusChange(order?._id, e.target.value)}
                        aria-label={`Cambiar estado del pedido ${order?.orderNumber || ''}`}
                        className='px-3 py-1 border border-gray-300 rounded-lg text-sm focus:border-primary focus:outline-none min-h-[44px]'
                    >
                        <option value='pendiente'>Pendiente</option>
                        <option value='confirmado'>Confirmado</option>
                        <option value='procesando'>Procesando</option>
                        <option value='enviado'>Enviado</option>
                        <option value='entregado'>Entregado</option>
                        <option value='cancelado'>Cancelado</option>
                    </select>
                );
            }
        },
        {
            id: 'actions',
            header: 'Acciones',
            enableSorting: false,
            meta: { isActions: true },
            cell: ({ row }) => {
                const order = row.original;
                return (
                    <button
                        type='button'
                        onClick={() => navigate(`/dashboard/admin/pedidos/${order?._id}`)}
                        className='text-primary hover:text-yellow-600 font-semibold text-sm flex items-center justify-center gap-1 min-h-[44px] min-w-[44px]'
                        aria-label={`Ver detalle del pedido ${order?.orderNumber || ''}`}
                        title='Ver detalle'
                    >
                        <span className='material-symbols-outlined' style={{ fontSize: '18px' }}>
                            visibility
                        </span>
                        <span className='hidden sm:inline'>Ver Detalle</span>
                    </button>
                );
            }
        }
    ], [handleStatusChange, navigate]);

    if (loading) {
        return (
            <div className='flex flex-col md:flex-row bg-gray-50 min-h-screen'>
                <AdminSidebar />
                <div className='flex-1 min-w-0 p-4 sm:p-6 md:p-8'>
                    <div className='text-center py-20'>
                        <span className='material-symbols-outlined animate-spin text-primary' style={{ fontSize: '60px' }}>
                            progress_activity
                        </span>
                        <p className='text-gray-600 mt-4 text-lg'>Cargando pedidos...</p>
                    </div>
                </div>
            </div>
        );
    }

    const filtersPanel = (
        <div className='grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4'>
            <div>
                <label className='block text-sm font-medium text-gray-700 mb-2'>
                    Estado del Pedido
                </label>
                <select
                    name='status'
                    value={filters.status}
                    onChange={handleFilterChange}
                    className='w-full px-4 py-2 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                >
                    <option value=''>Todos</option>
                    <option value='pendiente'>Pendiente</option>
                    <option value='confirmado'>Confirmado</option>
                    <option value='procesando'>Procesando</option>
                    <option value='enviado'>Enviado</option>
                    <option value='entregado'>Entregado</option>
                    <option value='cancelado'>Cancelado</option>
                </select>
            </div>

            <div>
                <label className='block text-sm font-medium text-gray-700 mb-2'>
                    Estado de Pago
                </label>
                <select
                    name='paymentStatus'
                    value={filters.paymentStatus}
                    onChange={handleFilterChange}
                    className='w-full px-4 py-2 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                >
                    <option value=''>Todos</option>
                    <option value='pendiente'>Pendiente</option>
                    <option value='pagado'>Pagado</option>
                    <option value='reembolsado'>Reembolsado</option>
                    <option value='rechazado'>Rechazado</option>
                </select>
            </div>

            <div>
                <label className='block text-sm font-medium text-gray-700 mb-2'>
                    Método de Pago
                </label>
                <select
                    name='paymentMethod'
                    value={filters.paymentMethod}
                    onChange={handleFilterChange}
                    className='w-full px-4 py-2 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                >
                    <option value=''>Todos</option>
                    <option value='transferencia'>Transferencia</option>
                    <option value='contrareembolso'>Contrareembolso</option>
                    <option value='tarjeta'>Tarjeta</option>
                </select>
            </div>
        </div>
    );

    return (
        <div className='flex flex-col md:flex-row bg-gray-50 min-h-screen'>
            <AdminSidebar />

            <div className='flex-1 min-w-0 p-4 sm:p-6 md:p-8'>
                <Breadcrumbs items={[
                    { label: 'Dashboard', href: '/dashboard/admin' },
                    { label: 'Pedidos' }
                ]} />

                <div className='bg-white rounded-lg shadow-lg p-4 sm:p-6 mt-6'>
                    <div className='flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4 mb-6'>
                        <h1 className='text-2xl sm:text-3xl font-bold text-secondary'>Gestión de Pedidos</h1>
                    </div>

                    <AdminTable
                        data={filteredOrders}
                        columns={columns}
                        getSearchText={(order) => [
                            order?.orderNumber,
                            order?.user?.name,
                            order?.user?.email
                        ].filter(Boolean).join(' ')}
                        searchPlaceholder='Número, cliente, email...'
                        itemLabel='pedidos'
                        totalCount={orders.length}
                        initialSorting={[{ id: 'createdAt', desc: true }]}
                        emptyMessage='No hay pedidos registrados'
                        emptySearchMessage='No se encontraron pedidos'
                        emptyFilteredMessage='No hay pedidos que coincidan con los filtros'
                        filters={filtersPanel}
                        error={error}
                        errorMessage='No se pudieron cargar los pedidos.'
                        onRetry={() => {
                            setLoading(true);
                            fetchOrders();
                        }}
                        resetKey={filtersKey}
                    />
                </div>
            </div>
        </div>
    );
};

export default AdminOrders;
