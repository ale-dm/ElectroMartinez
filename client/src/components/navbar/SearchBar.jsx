import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import axios from 'axios';
import { Command } from 'cmdk';
import { URLDevelopment } from '../../helpers/URL';

const MAX_SUGGESTIONS = 6;
const DEBOUNCE_MS = 300;
const NO_SELECTION = '__sin_seleccion__';

const formatPrice = (value) => {
  const amount = Number(value);
  return `${Number.isFinite(amount) ? amount.toFixed(2) : '0.00'}€`;
};

const readRecentSearches = () => {
  try {
    const parsed = JSON.parse(localStorage.getItem('recentSearches') || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
};

const SearchBar = () => {
  const [searchTerm, setSearchTerm] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [selectedValue, setSelectedValue] = useState(NO_SELECTION);
  const [searchState, setSearchState] = useState({ query: '', results: [], status: 'idle' });
  const [recentSearches, setRecentSearches] = useState([]);
  const navigate = useNavigate();
  const location = useLocation();
  const searchRef = useRef(null);
  const selectionSeed = useRef(0);

  const trimmed = searchTerm.trim();

  const resetSelection = () => {
    selectionSeed.current += 1;
    setSelectedValue(`${NO_SELECTION}_${selectionSeed.current}`);
  };

  useEffect(() => {
    setRecentSearches(readRecentSearches());
  }, []);

  useEffect(() => {
    setIsOpen(false);
    resetSelection();
  }, [location.pathname, location.search]);

  useEffect(() => {
    resetSelection();
  }, [trimmed]);

  useEffect(() => {
    if (!isOpen) {
      resetSelection();
    }
  }, [isOpen]);

  useEffect(() => {
    const handlePointerDown = (event) => {
      if (searchRef.current && !searchRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, []);

  useEffect(() => {
    if (!trimmed) {
      setSearchState({ query: '', results: [], status: 'idle' });
      return undefined;
    }

    const controller = new AbortController();
    let cancelled = false;

    const timer = setTimeout(async () => {
      if (cancelled) return;
      setSearchState({ query: trimmed, results: [], status: 'loading' });
      try {
        const response = await axios.get(`${URLDevelopment}/api/product/search`, {
          params: { search: trimmed, limit: MAX_SUGGESTIONS },
          signal: controller.signal
        });
        if (cancelled) return;
        const results = Array.isArray(response.data) ? response.data.slice(0, MAX_SUGGESTIONS) : [];
        setSearchState({ query: trimmed, results, status: 'success' });
      } catch (error) {
        if (cancelled || axios.isCancel(error) || error.code === 'ERR_CANCELED') return;
        setSearchState({ query: trimmed, results: [], status: 'error' });
      }
    }, DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed]);

  const stateIsCurrent = searchState.query === trimmed;
  const isLoading = trimmed.length > 0 && (!stateIsCurrent || searchState.status === 'loading');
  const results = stateIsCurrent ? searchState.results : [];
  const status = trimmed.length === 0 ? 'idle' : isLoading ? 'loading' : searchState.status;

  const saveRecentSearch = (term) => {
    try {
      const recent = readRecentSearches().filter((item) => item.toLowerCase() !== term.toLowerCase());
      recent.unshift(term);
      const next = recent.slice(0, 5);
      localStorage.setItem('recentSearches', JSON.stringify(next));
      setRecentSearches(next);
    } catch {
      setRecentSearches((current) => [term, ...current.filter((item) => item.toLowerCase() !== term.toLowerCase())].slice(0, 5));
    }
  };

  const clearRecentSearches = () => {
    try {
      localStorage.removeItem('recentSearches');
    } catch {
      // Sin localStorage, basta con limpiar el estado.
    }
    setRecentSearches([]);
  };

  const handleSearch = (term = searchTerm) => {
    const value = term.trim();
    if (!value) return;
    saveRecentSearch(value);
    navigate(`/shop?q=${encodeURIComponent(value)}`);
    setSearchTerm('');
    setIsOpen(false);
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    handleSearch(searchTerm);
  };

  const handleProductClick = (product) => {
    setIsOpen(false);
    setSearchTerm('');
    navigate(`/producto/${product._id}`);
  };

  const handleCommandKeyDown = (event) => {
    if (event.key === 'Escape') {
      if (isOpen) {
        event.preventDefault();
        setIsOpen(false);
      }
      return;
    }
    if (event.key === 'Enter') {
      const hasSelectedItem = event.currentTarget.querySelector('[cmdk-item][aria-selected="true"]');
      if (!hasSelectedItem) {
        event.preventDefault();
        handleSearch(searchTerm);
      }
    }
  };

  const showRecent = isOpen && trimmed.length === 0 && recentSearches.length > 0;
  const showQueryPanel = isOpen && trimmed.length > 0;

  return (
    <div className='relative flex-1 min-w-0 max-w-2xl' ref={searchRef}>
      <Command
        label='Buscar productos'
        shouldFilter={false}
        value={selectedValue}
        onValueChange={(value) => {
          if (value) {
            setSelectedValue(value);
          } else {
            resetSelection();
          }
        }}
        onKeyDown={handleCommandKeyDown}
        className='w-full'
      >
        <form onSubmit={handleSubmit} role='search'>
          <div className='relative'>
            <Command.Input
              type='text'
              placeholder='Buscar productos, marcas o categorías...'
              value={searchTerm}
              onValueChange={(value) => {
                setSearchTerm(value);
                resetSelection();
                setIsOpen(true);
              }}
              onFocus={() => setIsOpen(true)}
              enterKeyHint='search'
              className='w-full px-4 py-2 pr-12 text-base rounded-lg border-2 border-gray-300 focus:border-primary focus:outline-none'
            />
            <button
              type='submit'
              aria-label='Buscar'
              className='absolute right-2 top-1/2 transform -translate-y-1/2 bg-primary hover:bg-yellow-600 text-white px-4 py-1 rounded transition-colors'
            >
              <span className='material-symbols-outlined' style={{ fontSize: '20px' }} aria-hidden='true'>
                {isLoading ? 'progress_activity' : 'search'}
              </span>
            </button>
          </div>
        </form>

        {showRecent && (
          <div className='absolute z-50 w-full mt-2 bg-white rounded-lg shadow-2xl border border-gray-200 overflow-hidden'>
            <div className='p-3 border-b'>
              <div className='flex items-center justify-between mb-2 gap-2'>
                <span className='text-sm font-bold text-gray-700'>Búsquedas recientes</span>
                <button
                  type='button'
                  onClick={clearRecentSearches}
                  className='text-xs text-red-500 hover:text-red-700'
                >
                  Limpiar
                </button>
              </div>
              {recentSearches.map((recent, index) => (
                <button
                  key={`${recent}-${index}`}
                  type='button'
                  onClick={() => handleSearch(recent)}
                  className='flex items-center gap-2 w-full p-2 hover:bg-gray-100 rounded text-left'
                >
                  <span className='material-symbols-outlined text-gray-400' style={{ fontSize: '18px' }} aria-hidden='true'>
                    history
                  </span>
                  <span className='text-sm text-gray-700 truncate'>{recent}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {showQueryPanel && (
          <div className='absolute z-50 w-[max(100%,min(26rem,calc(100vw-4rem)))] mt-2 bg-white rounded-lg shadow-2xl border border-gray-200 overflow-hidden'>
            {status === 'loading' && (
              <div className='p-4 text-center text-gray-600' role='status' aria-live='polite'>
                <span className='material-symbols-outlined animate-spin text-primary block mx-auto' style={{ fontSize: '30px' }} aria-hidden='true'>
                  progress_activity
                </span>
                Buscando productos...
              </div>
            )}

            {status === 'error' && (
              <div className='p-4 text-center text-red-700' role='alert'>
                Ha fallado la búsqueda. Comprueba tu conexión e inténtalo de nuevo.
              </div>
            )}

            {status === 'success' && results.length === 0 && (
              <div className='p-4 text-center text-gray-500' role='status'>
                No hay resultados para «{trimmed}».
              </div>
            )}

            {status === 'success' && results.length > 0 && (
              <Command.List label='Resultados de búsqueda'>
                <div className='max-h-[min(21rem,calc(100dvh-12rem))] overflow-y-auto overscroll-contain'>
                  <div className='px-3 pt-3 pb-1 text-xs font-bold text-gray-500 uppercase'>
                    Productos
                  </div>
                  {results.map((product) => {
                    const firstImage = product.images && product.images.length > 0 ? product.images[0].url : null;
                    const displayPrice = product.isOnSale && product.finalPrice != null ? product.finalPrice : product.price;
                    const hasDiscount = product.isOnSale && product.discount?.percentage > 0;
                    return (
                      <Command.Item
                        key={product._id}
                        value={String(product._id)}
                        onSelect={() => handleProductClick(product)}
                        className='flex items-center gap-3 w-full px-3 py-2 cursor-pointer hover:bg-gray-100 data-[selected=true]:bg-gray-100'
                      >
                        {firstImage ? (
                          <img
                            src={firstImage}
                            alt=''
                            loading='lazy'
                            className='w-10 h-10 shrink-0 object-contain bg-white rounded'
                          />
                        ) : (
                          <div className='w-10 h-10 shrink-0 bg-white rounded flex items-center justify-center' aria-hidden='true'>
                            <span className='material-symbols-outlined text-gray-400' style={{ fontSize: '24px' }}>
                              inventory_2
                            </span>
                          </div>
                        )}
                        <div className='flex-1 min-w-0'>
                          <p className='text-sm text-secondary font-medium line-clamp-2 break-words'>{product.name}</p>
                          <div className='flex items-center gap-2 flex-wrap'>
                            {hasDiscount ? (
                              <>
                                <span className='text-xs text-gray-400 line-through'>{formatPrice(product.price)}</span>
                                <span className='text-sm font-bold text-red-600'>{formatPrice(displayPrice)}</span>
                              </>
                            ) : (
                              <span className='text-sm font-bold text-primary'>{formatPrice(displayPrice)}</span>
                            )}
                          </div>
                        </div>
                      </Command.Item>
                    );
                  })}
                </div>
                <Command.Item
                  value='ver-todos'
                  onSelect={() => handleSearch(trimmed)}
                  className='flex shrink-0 items-center gap-2 w-full px-3 py-3 border-t border-gray-200 text-sm font-bold text-secondary cursor-pointer hover:bg-gray-100 data-[selected=true]:bg-gray-100'
                >
                  <span className='material-symbols-outlined text-primary' style={{ fontSize: '20px' }} aria-hidden='true'>
                    search
                  </span>
                  <span className='truncate'>Ver todos los resultados</span>
                </Command.Item>
              </Command.List>
            )}
          </div>
        )}
      </Command>
    </div>
  );
};

export default SearchBar;
