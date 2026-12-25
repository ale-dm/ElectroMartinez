import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import AdminSidebar from '../../components/admin/AdminSidebar';
import Breadcrumbs from '../../components/admin/Breadcrumbs';
import ConfirmModal from '../../components/admin/ConfirmModal';
import AdminTable, { sortingFns } from '../../components/admin/AdminTable';
import { URLDevelopment } from '../../helpers/URL';
import axios from 'axios';
import { toast } from 'react-toastify';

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

const getQuantity = (product) => {
    const quantity = toFiniteNumber(product?.quantity);
    return quantity === null ? 0 : quantity;
};

const AdminProducts = () => {
    const [products, setProducts] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(false);
    const [deleteModal, setDeleteModal] = useState({ isOpen: false, productId: null, productName: '' });
    const [resetSearchKey, setResetSearchKey] = useState(0);
    const requestSeq = useRef(0);
    const activeController = useRef(null);

    // Estados para filtros
    const [categories, setCategories] = useState([]);
    const [brands, setBrands] = useState([]);
    const [filters, setFilters] = useState({
        category: '',
        brand: '',
        stock: 'all', // all, in-stock, low-stock, out-of-stock
        featured: 'all', // all, yes, no
        isActive: 'all' // all, active, inactive
    });

    const fetchProducts = useCallback(async () => {
        const requestId = ++requestSeq.current;
        if (activeController.current) activeController.current.abort();
        const controller = new AbortController();
        activeController.current = controller;
        setError(false);

        try {
            const res = await axios.get(`${URLDevelopment}/api/admin/products`, {
                headers: {
                    'x-auth-token': localStorage.getItem('token')
                },
                signal: controller.signal
            });
            if (requestId !== requestSeq.current) return;
            setProducts(Array.isArray(res.data) ? res.data : []);
        } catch (err) {
            if (controller.signal.aborted || requestId !== requestSeq.current) return;
            if (axios.isCancel?.(err) || err?.code === 'ERR_CANCELED') return;
            console.error('Error al cargar productos:', err);
            setError(true);
            toast.error('Error al cargar productos');
        } finally {
            if (requestId === requestSeq.current) {
                setLoading(false);
            }
        }
    }, []);

    const fetchCategories = async () => {
        try {
            const res = await axios.get(`${URLDevelopment}/api/category/all`);
            setCategories(Array.isArray(res.data) ? res.data : []);
        } catch (err) {
            console.error('Error al cargar categorías:', err);
        }
    };

    const fetchBrands = async () => {
        try {
            const res = await axios.get(`${URLDevelopment}/api/brand/all`);
            setBrands(Array.isArray(res.data) ? res.data : []);
        } catch (err) {
            console.error('Error al cargar marcas:', err);
        }
    };

    useEffect(() => {
        fetchProducts();
        fetchCategories();
        fetchBrands();
        return () => {
            requestSeq.current++;
            activeController.current?.abort();
        };
    }, [fetchProducts]);

    const filteredProducts = useMemo(() => {
        let filtered = [...products];

        // Filtro por categoría
        if (filters.category) {
            filtered = filtered.filter((product) => {
                const categoryId = product?.category && typeof product.category === 'object'
                    ? product.category._id
                    : product?.category;
                return categoryId === filters.category;
            });
        }

        // Filtro por marca
        if (filters.brand) {
            const brand = filters.brand.toLowerCase();
            filtered = filtered.filter((product) => (product?.brand || '').toLowerCase() === brand);
        }

        // Filtro por stock
        if (filters.stock !== 'all') {
            if (filters.stock === 'in-stock') {
                filtered = filtered.filter((product) => getQuantity(product) > 10);
            } else if (filters.stock === 'low-stock') {
                filtered = filtered.filter((product) => {
                    const quantity = getQuantity(product);
                    return quantity > 0 && quantity <= 10;
                });
            } else if (filters.stock === 'out-of-stock') {
                filtered = filtered.filter((product) => getQuantity(product) === 0);
            }
        }

        // Filtro por destacado
        if (filters.featured !== 'all') {
            filtered = filtered.filter((product) =>
                filters.featured === 'yes' ? product?.featured === true : product?.featured !== true
            );
        }

        // Filtro por activo/inactivo
        if (filters.isActive !== 'all') {
            filtered = filtered.filter((product) =>
                filters.isActive === 'active' ? product?.isActive !== false : product?.isActive === false
            );
        }

        return filtered;
    }, [products, filters]);

    const filtersKey = useMemo(
        () => [filters.category, filters.brand, filters.stock, filters.featured, filters.isActive].join('|'),
        [filters]
    );

    const handleFilterChange = (filterName, value) => {
        setFilters((prev) => ({
            ...prev,
            [filterName]: value
        }));
    };

    const clearFilters = () => {
        setFilters({
            category: '',
            brand: '',
            stock: 'all',
            featured: 'all',
            isActive: 'all'
        });
        setResetSearchKey((key) => key + 1);
    };

    const handleDelete = useCallback((productId, productName) => {
        setDeleteModal({ isOpen: true, productId, productName });
    }, []);

    const confirmDelete = async () => {
        try {
            await axios.delete(`${URLDevelopment}/api/product/${deleteModal.productId}`);
            toast.success('Producto eliminado correctamente');
            setLoading(true);
            await fetchProducts();
        } catch (err) {
            console.error('Error al eliminar producto:', err);
            toast.error('Error al eliminar el producto');
        }
    };

    const handleRetry = () => {
        setLoading(true);
        fetchProducts();
    };

    const columns = useMemo(() => [
        {
            id: 'image',
            header: 'Imagen',
            enableSorting: false,
            cell: ({ row }) => {
                const product = row.original;
                const imageUrl = product?.images?.[0]?.url;
                return imageUrl ? (
                    <img
                        src={imageUrl}
                        alt={product?.name || 'Producto'}
                        className='w-16 h-16 object-cover rounded-lg'
                    />
                ) : (
                    <div className='w-16 h-16 bg-gray-100 rounded-lg flex items-center justify-center'>
                        <span className='material-symbols-outlined text-gray-400'>
                            inventory_2
                        </span>
                    </div>
                );
            }
        },
        {
            id: 'name',
            header: 'Nombre',
            accessorFn: (product) => product?.name ?? '',
            sortingFn: sortingFns.text,
            cell: ({ row }) => {
                const product = row.original;
                return (
                    <div className='flex items-center gap-2'>
                        <div>
                            <p className='font-semibold text-secondary text-base'>{product?.name || 'Sin nombre'}</p>
                            <p className='text-sm text-gray-600 truncate max-w-xs'>
                                {product?.description}
                            </p>
                            {product?.brand && (
                                <p className='text-xs text-gray-500 mt-1'>Marca: {product.brand}</p>
                            )}
                        </div>
                    </div>
                );
            }
        },
        {
            id: 'price',
            header: 'Precio',
            accessorFn: (product) => toFiniteNumber(product?.price),
            sortingFn: sortingFns.number,
            cell: ({ row }) => {
                const product = row.original;
                const price = product?.price;
                return (
                    <span className='font-semibold text-primary text-base'>
                        {price === null || price === undefined || price === '' ? '—' : `${price}€`}
                    </span>
                );
            }
        },
        {
            id: 'quantity',
            header: 'Stock',
            accessorFn: (product) => getQuantity(product),
            sortingFn: sortingFns.number,
            cell: ({ row }) => {
                const quantity = getQuantity(row.original);
                return (
                    <span className={`px-3 py-1 rounded-full text-sm font-bold ${
                        quantity > 10
                            ? 'bg-green-100 text-green-800'
                            : quantity >= 5
                            ? 'bg-yellow-100 text-yellow-800'
                            : quantity > 0
                            ? 'bg-orange-100 text-orange-800'
                            : 'bg-red-100 text-red-800'
                    }`}>
                        {quantity} unid.
                    </span>
                );
            }
        },
        {
            id: 'category',
            header: 'Categoría',
            accessorFn: (product) => product?.category?.name || 'Sin categoría',
            sortingFn: sortingFns.text,
            cell: ({ row }) => (
                <span className='text-gray-600'>
                    {row.original?.category?.name || 'Sin categoría'}
                </span>
            )
        },
        {
            id: 'featured',
            header: 'Estado',
            accessorFn: (product) => (product?.featured ? 1 : 0),
            sortingFn: sortingFns.number,
            cell: ({ row }) => (
                row.original?.featured ? (
                    <span className='inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-bold bg-yellow-100 text-yellow-800'>
                        <span className='material-symbols-outlined' style={{ fontSize: '16px' }}>star</span>
                        Destacado
                    </span>
                ) : (
                    <span className='text-gray-400'>—</span>
                )
            )
        },
        {
            id: 'actions',
            header: 'Acciones',
            enableSorting: false,
            meta: { isActions: true },
            cell: ({ row }) => {
                const product = row.original;
                return (
                    <div className='flex flex-col sm:flex-row items-center justify-center gap-2'>
                        <Link
                            to={`/producto/${product?._id}`}
                            target='_blank'
                            rel='noopener noreferrer'
                            className='inline-flex items-center justify-center min-w-[44px] min-h-[44px] p-2 bg-gray-500 hover:bg-gray-600 text-white rounded-lg transition-colors'
                            title='Ver en tienda'
                            aria-label={`Ver ${product?.name || 'producto'} en la tienda`}
                        >
                            <span className='material-symbols-outlined' style={{ fontSize: '20px' }}>
                                visibility
                            </span>
                        </Link>
                        <Link
                            to={`/dashboard/admin/products/edit/${product?._id}`}
                            className='inline-flex items-center justify-center min-w-[44px] min-h-[44px] p-2 bg-blue-500 hover:bg-blue-600 text-white rounded-lg transition-colors'
                            title='Editar'
                            aria-label={`Editar ${product?.name || 'producto'}`}
                        >
                            <span className='material-symbols-outlined' style={{ fontSize: '20px' }}>
                                edit
                            </span>
                        </Link>
                        <button
                            type='button'
                            onClick={() => handleDelete(product?._id, product?.name || 'producto')}
                            className='inline-flex items-center justify-center min-w-[44px] min-h-[44px] p-2 bg-red-500 hover:bg-red-600 text-white rounded-lg transition-colors'
                            title='Eliminar'
                            aria-label={`Eliminar ${product?.name || 'producto'}`}
                        >
                            <span className='material-symbols-outlined' style={{ fontSize: '20px' }}>
                                delete
                            </span>
                        </button>
                    </div>
                );
            }
        },
        {
            id: 'createdAt',
            header: 'Fecha de creación',
            accessorFn: (product) => toDateValue(product?.createdAt),
            sortingFn: sortingFns.number
        }
    ], [handleDelete]);

    if (loading) {
        return (
            <div className='flex flex-col md:flex-row bg-gray-50 min-h-screen'>
                <AdminSidebar />
                <div className='flex-1 min-w-0 p-4 sm:p-6 md:p-8'>
                    <div className='text-center py-20'>
                        <span className='material-symbols-outlined animate-spin text-primary' style={{ fontSize: '60px' }}>
                            progress_activity
                        </span>
                        <p className='text-gray-600 mt-4 text-lg'>Cargando productos...</p>
                    </div>
                </div>
            </div>
        );
    }

    const filtersPanel = (
        <div className='grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4'>
            {/* Filtro por Categoría */}
            <div>
                <label className='block text-sm font-medium text-gray-700 mb-2'>
                    Categoría
                </label>
                <select
                    value={filters.category}
                    onChange={(e) => handleFilterChange('category', e.target.value)}
                    className='w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                >
                    <option value=''>Todas</option>
                    {categories.map((cat) => (
                        <option key={cat._id} value={cat._id}>
                            {cat.parent ? `  ↳ ${cat.name}` : cat.name}
                        </option>
                    ))}
                </select>
            </div>

            {/* Filtro por Marca */}
            <div>
                <label className='block text-sm font-medium text-gray-700 mb-2'>
                    Marca
                </label>
                <select
                    value={filters.brand}
                    onChange={(e) => handleFilterChange('brand', e.target.value)}
                    className='w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                >
                    <option value=''>Todas</option>
                    {brands.map((brand) => (
                        <option key={brand._id} value={brand.name}>
                            {brand.name}
                        </option>
                    ))}
                </select>
            </div>

            {/* Filtro por Stock */}
            <div>
                <label className='block text-sm font-medium text-gray-700 mb-2'>
                    Stock
                </label>
                <select
                    value={filters.stock}
                    onChange={(e) => handleFilterChange('stock', e.target.value)}
                    className='w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                >
                    <option value='all'>Todos</option>
                    <option value='in-stock'>En stock (&gt;10)</option>
                    <option value='low-stock'>Stock bajo (1-10)</option>
                    <option value='out-of-stock'>Sin stock (0)</option>
                </select>
            </div>

            {/* Filtro por Destacado */}
            <div>
                <label className='block text-sm font-medium text-gray-700 mb-2'>
                    Destacado
                </label>
                <select
                    value={filters.featured}
                    onChange={(e) => handleFilterChange('featured', e.target.value)}
                    className='w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                >
                    <option value='all'>Todos</option>
                    <option value='yes'>Sí</option>
                    <option value='no'>No</option>
                </select>
            </div>

            {/* Filtro por Estado */}
            <div>
                <label className='block text-sm font-medium text-gray-700 mb-2'>
                    Estado
                </label>
                <select
                    value={filters.isActive}
                    onChange={(e) => handleFilterChange('isActive', e.target.value)}
                    className='w-full px-3 py-2 border border-gray-300 rounded-lg focus:border-primary focus:outline-none'
                >
                    <option value='all'>Todos</option>
                    <option value='active'>Activos</option>
                    <option value='inactive'>Inactivos</option>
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
                    { label: 'Productos' }
                ]} />

                <div className='bg-white rounded-lg shadow-lg p-4 sm:p-6 mt-6'>
                    <div className='flex flex-col sm:flex-row sm:justify-between sm:items-center gap-4 mb-6'>
                        <h1 className='text-2xl sm:text-3xl font-bold text-secondary'>Gestión de Productos</h1>
                        <Link
                            to='/dashboard/admin/products/new'
                            className='inline-flex items-center justify-center gap-2 bg-primary hover:bg-yellow-600 text-white px-6 py-2 rounded-lg transition-colors'
                        >
                            <span className='material-symbols-outlined'>add</span>
                            Nuevo Producto
                        </Link>
                    </div>

                    <AdminTable
                        data={filteredProducts}
                        columns={columns}
                        getSearchText={(product) => [
                            product?.name,
                            product?.sku,
                            product?.description,
                            product?.brand
                        ].filter(Boolean).join(' ')}
                        searchPlaceholder='Buscar por nombre, SKU, descripción o marca...'
                        itemLabel='productos'
                        totalCount={products.length}
                        initialSorting={[{ id: 'createdAt', desc: true }]}
                        hiddenColumnIds={['createdAt']}
                        emptyMessage='No hay productos registrados'
                        emptySearchMessage='No se encontraron productos'
                        emptyFilteredMessage='No hay productos que coincidan con los filtros'
                        emptyIcon='inventory_2'
                        emptyAction={(
                            <Link
                                to='/dashboard/admin/products/new'
                                className='inline-block mt-4 bg-primary hover:bg-yellow-600 text-white font-bold py-3 px-6 rounded-lg transition-colors'
                            >
                                Crear Primer Producto
                            </Link>
                        )}
                        filters={filtersPanel}
                        toolbarActions={(
                            <button
                                type='button'
                                onClick={clearFilters}
                                className='flex items-center gap-2 px-4 py-2 text-sm text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors'
                            >
                                <span className='material-symbols-outlined' style={{ fontSize: '18px' }}>
                                    filter_alt_off
                                </span>
                                Limpiar filtros
                            </button>
                        )}
                        error={error}
                        errorMessage='No se pudieron cargar los productos.'
                        onRetry={handleRetry}
                        resetKey={filtersKey}
                        resetSearchKey={resetSearchKey}
                    />
                </div>

                {/* Modal de confirmación */}
                <ConfirmModal
                    isOpen={deleteModal.isOpen}
                    onClose={() => setDeleteModal({ isOpen: false, productId: null, productName: '' })}
                    onConfirm={confirmDelete}
                    title='¿Eliminar producto?'
                    message={`¿Estás seguro de que deseas eliminar "${deleteModal.productName}"? Esta acción no se puede deshacer.`}
                    confirmText='Sí, eliminar'
                    cancelText='Cancelar'
                />
            </div>
        </div>
    );
};

export default AdminProducts;
