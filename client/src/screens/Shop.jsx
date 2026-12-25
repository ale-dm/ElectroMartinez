import React, { useEffect, useMemo, useRef, useState } from 'react';
import { connect } from 'react-redux';
import { useSearchParams } from 'react-router-dom';
import axios from 'axios';
import Container from '../components/container/Container';
import ProductCard from '../components/products/ProductCard';
import FilterSidebar from '../components/filters/FilterSidebar';
import SEO from '../components/SEO';
import { getProducts } from '../data/reducers/product';
import { URLDevelopment } from '../helpers/URL';

const getDefaultFilters = () => ({
    category: null,
    brand: null,
    tags: [],
    colors: [],
    minRating: null,
    condition: null,
    availability: null,
    priceRange: { min: 0, max: 10000 }
});

const countActiveFilters = (filters) => {
    if (!filters) return 0;
    let count = 0;
    if (filters.category) count += 1;
    if (filters.brand) count += 1;
    if (filters.tags?.length) count += filters.tags.length;
    if (filters.colors?.length) count += filters.colors.length;
    if (filters.minRating) count += 1;
    if (filters.condition) count += 1;
    if (filters.availability) count += 1;
    if (filters.priceRange && (filters.priceRange.min > 0 || filters.priceRange.max < 10000)) count += 1;
    return count;
};

const Shop = ({ getProducts, products, loading }) => {
    const [searchParams, setSearchParams] = useSearchParams();
    const q = (searchParams.get('q') || '').trim();
    const isSearching = q.length > 0;
    const [sortBy, setSortBy] = useState('createdAt');
    const [order, setOrder] = useState('desc');
    const [filters, setFilters] = useState(getDefaultFilters);
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [searchState, setSearchState] = useState({ query: '', results: [], loading: false, error: null });
    const [retryToken, setRetryToken] = useState(0);
    const filterButtonRef = useRef(null);
    const filterPanelRef = useRef(null);
    const filtersWereOpenRef = useRef(false);
    const activeFilterCount = useMemo(() => countActiveFilters(filters), [filters]);

    useEffect(() => {
        if (!filtersOpen) return undefined;
        const panel = filterPanelRef.current;
        const focusable = panel?.querySelector('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
        focusable?.focus();
        return undefined;
    }, [filtersOpen]);

    useEffect(() => {
        if (filtersOpen) {
            filtersWereOpenRef.current = true;
            return;
        }
        if (filtersWereOpenRef.current) {
            filtersWereOpenRef.current = false;
            filterButtonRef.current?.focus();
        }
    }, [filtersOpen]);

    useEffect(() => {
        if (!filtersOpen) return undefined;
        const handleKeyDown = (event) => {
            if (event.key === 'Escape') setFiltersOpen(false);
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [filtersOpen]);

    useEffect(() => {
        if (typeof window === 'undefined' || !window.matchMedia) return undefined;
        const desktopQuery = window.matchMedia('(min-width: 1024px)');
        const closeOnDesktop = (event) => {
            if (event.matches) setFiltersOpen(false);
        };
        if (desktopQuery.matches) setFiltersOpen(false);
        desktopQuery.addEventListener('change', closeOnDesktop);
        return () => desktopQuery.removeEventListener('change', closeOnDesktop);
    }, []);

    // Cargar filtros desde URL al montar
    useEffect(() => {
        const categoryParam = searchParams.get('category');
        const brandParam = searchParams.get('brand');
        const tagsParam = searchParams.get('tags');
        const minPriceParam = searchParams.get('minPrice');
        const maxPriceParam = searchParams.get('maxPrice');
        const minRatingParam = searchParams.get('minRating');

        setFilters(prev => ({
            ...prev,
            category: categoryParam || null,
            brand: brandParam || null,
            tags: tagsParam ? tagsParam.split(',') : [],
            priceRange: {
                min: minPriceParam ? Number(minPriceParam) : 0,
                max: maxPriceParam ? Number(maxPriceParam) : 10000
            },
            minRating: minRatingParam ? Number(minRatingParam) : null
        }));
    }, []);

    useEffect(() => {
        if (!isSearching) {
            getProducts(sortBy, order, 100);
        }
    }, [isSearching, getProducts, sortBy, order]);

    useEffect(() => {
        if (!isSearching) {
            setSearchState({ query: '', results: [], loading: false, error: null });
            return;
        }

        let active = true;
        const controller = new AbortController();

        setSearchState({ query: q, results: [], loading: true, error: null });

        axios.get(`${URLDevelopment}/api/product/search`, {
            params: { search: q },
            signal: controller.signal
        })
            .then((res) => {
                if (!active) return;
                setSearchState({
                    query: q,
                    results: Array.isArray(res.data) ? res.data : [],
                    loading: false,
                    error: null
                });
            })
            .catch((error) => {
                if (!active || axios.isCancel(error) || error.code === 'ERR_CANCELED') return;
                setSearchState({
                    query: q,
                    results: [],
                    loading: false,
                    error: 'No se ha podido realizar la búsqueda. Comprueba tu conexión e inténtalo de nuevo.'
                });
            });

        return () => {
            active = false;
            controller.abort();
        };
    }, [isSearching, q, retryToken]);

    const searchPending = isSearching && (searchState.query !== q || searchState.loading);
    const searchError = isSearching && searchState.query === q ? searchState.error : null;

    const baseProducts = useMemo(() => {
        if (!isSearching) return products;
        if (searchState.query !== q || searchState.error) return [];
        return searchState.results;
    }, [isSearching, products, searchState, q]);

    const baseLoading = isSearching ? searchPending : loading;

    useEffect(() => {
        // Actualizar URL con filtros y búsqueda
        const params = new URLSearchParams();
        if (q) params.set('q', q);
        if (filters.category) params.set('category', filters.category);
        if (filters.brand) params.set('brand', filters.brand);
        if (filters.tags && filters.tags.length > 0) params.set('tags', filters.tags.join(','));
        if (filters.priceRange.min > 0) params.set('minPrice', filters.priceRange.min.toString());
        if (filters.priceRange.max < 10000) params.set('maxPrice', filters.priceRange.max.toString());
        if (filters.minRating) params.set('minRating', filters.minRating.toString());
        
        setSearchParams(params, { replace: true });
    }, [filters, q]);

    const filteredProducts = useMemo(() => {
        let filtered = [...baseProducts];

        // Filtro por categoría
        if (filters.category) {
            filtered = filtered.filter(p => p.category && p.category._id === filters.category);
        }

        // Filtro por marca
        if (filters.brand) {
            filtered = filtered.filter(p => p.brand && p.brand === filters.brand);
        }

        // Filtro por tags
        if (filters.tags && filters.tags.length > 0) {
            filtered = filtered.filter(p => 
                p.tags && p.tags.some(tag => filters.tags.includes(tag))
            );
        }

        // Filtro por colores
        if (filters.colors && filters.colors.length > 0) {
            filtered = filtered.filter(p => 
                p.colors && p.colors.some(color => filters.colors.includes(color.name))
            );
        }

        // Filtro por rating mínimo
        if (filters.minRating) {
            filtered = filtered.filter(p => 
                p.rating && p.rating.average >= filters.minRating
            );
        }

        // Filtro por condición
        if (filters.condition) {
            filtered = filtered.filter(p => p.condition === filters.condition);
        }

        // Filtro por disponibilidad
        if (filters.availability) {
            filtered = filtered.filter(p => p.availability === filters.availability);
        }

        // Filtro por rango de precio (considerando descuentos)
        filtered = filtered.filter(p => {
            const finalPrice = p.isOnSale && p.finalPrice != null ? p.finalPrice : p.price;
            return finalPrice >= filters.priceRange.min && finalPrice <= filters.priceRange.max;
        });

        // Ordenar
        filtered.sort((a, b) => {
            if (sortBy === 'price') {
                const priceA = (a.isOnSale && a.finalPrice != null ? a.finalPrice : a.price) || 0;
                const priceB = (b.isOnSale && b.finalPrice != null ? b.finalPrice : b.price) || 0;
                return order === 'asc' ? priceA - priceB : priceB - priceA;
            }
            if (sortBy === 'name') {
                const comparison = (a.name || '').localeCompare(b.name || '', 'es', { sensitivity: 'base' });
                return order === 'asc' ? comparison : -comparison;
            }
            const dateA = new Date(a.createdAt || 0).getTime();
            const dateB = new Date(b.createdAt || 0).getTime();
            return order === 'asc' ? dateA - dateB : dateB - dateA;
        });

        return filtered;
    }, [baseProducts, filters, sortBy, order]);

    const clearSearch = () => {
        const params = new URLSearchParams(searchParams);
        params.delete('q');
        setSearchParams(params);
    };

    const clearFilters = () => {
        setFilters(getDefaultFilters());
    };

    const handleSortChange = (e) => {
        const value = e.target.value;
        if (value === 'price-asc') {
            setSortBy('price');
            setOrder('asc');
        } else if (value === 'price-desc') {
            setSortBy('price');
            setOrder('desc');
        } else if (value === 'name-asc') {
            setSortBy('name');
            setOrder('asc');
        } else {
            setSortBy('createdAt');
            setOrder('desc');
        }
    };

    return (
        <>
            <SEO 
                title="Tienda - Todos los Productos"
                description="Explora nuestro catálogo completo de electrodomésticos. Filtra por categoría, marca, precio y más. Envío gratis."
                keywords="tienda electrodomésticos, catálogo, comprar online, ofertas"
            />
            {/* Header */}
            <div className='bg-gradient-to-r from-secondary to-dark text-white py-8'>
                <Container>
                    <h1 className='text-3xl md:text-4xl font-bold text-center'>
                        Nuestros <span className='text-primary'>Productos</span>
                    </h1>
                    <p className='text-center text-gray-300 mt-2'>
                        Encuentra los mejores electrodomésticos
                    </p>
                </Container>
            </div>

            <Container>
                <div className='my-8'>
                    <div className='lg:hidden mb-4'>
                        <button
                            ref={filterButtonRef}
                            type='button'
                            aria-expanded={filtersOpen}
                            aria-controls='filtros-panel'
                            onClick={() => setFiltersOpen(open => !open)}
                            className='inline-flex items-center gap-2 bg-white border border-gray-300 rounded-lg px-4 py-2 font-medium text-secondary shadow-sm hover:border-primary focus:outline-none focus:ring-2 focus:ring-primary'
                        >
                            <span className='material-symbols-outlined' style={{ fontSize: '20px' }} aria-hidden='true'>tune</span>
                            <span>Filtros</span>
                            {activeFilterCount > 0 && (
                                <>
                                    <span aria-hidden='true' className='inline-flex items-center justify-center min-w-[1.5rem] h-6 px-1.5 rounded-full bg-primary text-secondary text-xs font-bold'>
                                        {activeFilterCount}
                                    </span>
                                    <span className='sr-only'>{`(${activeFilterCount} ${activeFilterCount === 1 ? 'activo' : 'activos'})`}</span>
                                </>
                            )}
                        </button>
                    </div>
                    <div className='grid grid-cols-1 lg:grid-cols-4 gap-6'>
                        {/* Sidebar de Filtros */}
                        <div
                            id='filtros-panel'
                            ref={filterPanelRef}
                            className={`${filtersOpen ? 'block' : 'hidden'} lg:block lg:col-span-1`}
                        >
                            <button
                                type='button'
                                onClick={() => setFiltersOpen(false)}
                                className='lg:hidden mb-2 inline-flex items-center gap-2 text-sm font-medium text-secondary hover:text-primary'
                            >
                                <span className='material-symbols-outlined' style={{ fontSize: '20px' }} aria-hidden='true'>close</span>
                                Cerrar filtros
                            </button>
                            <FilterSidebar 
                                onFilterChange={setFilters}
                                currentFilters={filters}
                            />
                        </div>

                        {/* Productos */}
                        <div className='lg:col-span-3'>
                            {isSearching && (
                                <div className='flex flex-wrap items-center gap-2 mb-4 min-w-0'>
                                    <span className='text-gray-600'>Búsqueda:</span>
                                    <span className='inline-flex items-center gap-1 max-w-full min-w-0 rounded-full bg-primary/20 border border-primary px-3 py-1 text-secondary'>
                                        <span className='truncate'>{q}</span>
                                        <button
                                            type='button'
                                            onClick={clearSearch}
                                            aria-label={`Quitar búsqueda ${q}`}
                                            className='shrink-0 flex items-center justify-center rounded-full hover:bg-primary/40 transition-colors'
                                        >
                                            <span className='material-symbols-outlined' style={{ fontSize: '18px' }}>
                                                close
                                            </span>
                                        </button>
                                    </span>
                                </div>
                            )}

                            {/* Filtros y Ordenar */}
                            <div className='flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-6'>
                                <div className='min-w-0 max-w-full'>
                                    {!baseLoading && !searchError && (
                                        <p className='text-gray-600 break-words'>
                                            {isSearching
                                                ? `${filteredProducts.length} resultado${filteredProducts.length !== 1 ? 's' : ''} para «${q}»`
                                                : `${filteredProducts.length} producto${filteredProducts.length !== 1 ? 's' : ''} encontrado${filteredProducts.length !== 1 ? 's' : ''}`}
                                        </p>
                                    )}
                                </div>
                                
                                <div className='flex items-center gap-2'>
                                    <label htmlFor='sort' className='text-gray-600'>
                                        Ordenar por:
                                    </label>
                                    <select
                                        id='sort'
                                        onChange={handleSortChange}
                                        className='border border-gray-300 rounded-lg px-4 py-2 focus:border-primary focus:outline-none'
                                    >
                                        <option value='createdAt-desc'>Más reciente</option>
                                        <option value='price-asc'>Precio: menor a mayor</option>
                                        <option value='price-desc'>Precio: mayor a menor</option>
                                        <option value='name-asc'>Nombre: A-Z</option>
                                    </select>
                                </div>
                            </div>

                            {/* Loading */}
                            {baseLoading && (
                                <div className='text-center py-12'>
                                    <span className='material-symbols-outlined animate-spin text-primary' style={{fontSize: '48px'}}>
                                        progress_activity
                                    </span>
                                    <p className='text-gray-600 mt-4'>
                                        {isSearching ? 'Buscando productos...' : 'Cargando productos...'}
                                    </p>
                                </div>
                            )}

                            {/* Error de búsqueda */}
                            {!baseLoading && searchError && (
                                <div className='text-center py-12' role='alert'>
                                    <span className='material-symbols-outlined text-red-300' style={{fontSize: '80px'}}>
                                        error
                                    </span>
                                    <p className='text-gray-600 mt-4 text-lg'>{searchError}</p>
                                    <button
                                        type='button'
                                        onClick={() => setRetryToken(token => token + 1)}
                                        className='mt-4 bg-primary hover:bg-yellow-600 text-secondary font-bold px-6 py-2 rounded transition-colors'
                                    >
                                        Reintentar
                                    </button>
                                </div>
                            )}

                            {/* Grid de Productos */}
                            {!baseLoading && !searchError && filteredProducts.length > 0 && (
                                <div className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6'>
                                    {filteredProducts.map((product) => (
                                        <ProductCard key={product._id} product={product} />
                                    ))}
                                </div>
                            )}

                            {/* No hay productos */}
                            {!baseLoading && !searchError && filteredProducts.length === 0 && (
                                <div className='text-center py-12 min-w-0 max-w-full'>
                                    <span className='material-symbols-outlined text-gray-300' style={{fontSize: '80px'}}>
                                        inventory_2
                                    </span>
                                    {isSearching && baseProducts.length > 0 ? (
                                        <>
                                            <p className='text-gray-600 mt-4 text-lg break-words px-4'>
                                                Ningún resultado de «{q}» coincide con los filtros
                                            </p>
                                            <button
                                                type='button'
                                                onClick={clearFilters}
                                                className='mt-4 bg-primary hover:bg-yellow-600 text-secondary font-bold px-6 py-2 rounded transition-colors'
                                            >
                                                Quitar filtros
                                            </button>
                                        </>
                                    ) : (
                                        <>
                                            <p className='text-gray-600 mt-4 text-lg break-words px-4'>
                                                {isSearching
                                                    ? `No hay productos que coincidan con «${q}»`
                                                    : 'No hay productos que coincidan con los filtros'}
                                            </p>
                                            {activeFilterCount > 0 && (
                                                <button
                                                    type='button'
                                                    onClick={clearFilters}
                                                    className='mt-4 bg-primary hover:bg-yellow-600 text-secondary font-bold px-6 py-2 rounded transition-colors'
                                                >
                                                    Quitar filtros
                                                </button>
                                            )}
                                        </>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </Container>
        </>
    );
};

const mapStateToProps = (state) => ({
    products: state.product.products,
    loading: state.product.loading
});

export default connect(mapStateToProps, { getProducts })(Shop);
