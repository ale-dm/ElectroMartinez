import { createSlice } from '@reduxjs/toolkit';

const CART_STORAGE_KEY = 'cart';
// La versión 1 guardaba como stock la cantidad añadida, no las existencias.
const CART_STORAGE_VERSION = 2;

const toNumber = (value) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
};

const normalizeStock = (value) => {
    const n = toNumber(value);
    if (n === null || n <= 0) return 0;
    return Math.floor(n);
};

const clampQuantity = (value, stock, fallback = 1) => {
    const n = toNumber(value);
    const base = n === null ? fallback : Math.floor(n);
    return Math.min(Math.max(1, base), stock);
};

const sanitizeCartItem = (item) => {
    if (!item || typeof item !== 'object' || item._id === undefined || item._id === null) {
        return null;
    }
    const stock = normalizeStock(item.stock);
    const price = toNumber(item.price);
    if (stock <= 0 || price === null || price < 0) {
        return null;
    }
    return {
        _id: item._id,
        name: typeof item.name === 'string' ? item.name : '',
        price,
        image: item.image || null,
        stock,
        quantity: clampQuantity(item.quantity, stock, 1),
        brand: item.brand || ''
    };
};

// Cargar carrito desde localStorage
const loadCartFromStorage = () => {
    try {
        const cartData = localStorage.getItem(CART_STORAGE_KEY);
        if (!cartData) {
            return [];
        }
        const parsed = JSON.parse(cartData);
        if (
            !parsed ||
            parsed.version !== CART_STORAGE_VERSION ||
            !Array.isArray(parsed.items)
        ) {
            // Formato antiguo (el stock guardado no es fiable) o desconocido: se descarta sin error.
            localStorage.removeItem(CART_STORAGE_KEY);
            return [];
        }
        return parsed.items.map(sanitizeCartItem).filter(Boolean);
    } catch (error) {
        console.error('Error al cargar carrito desde localStorage:', error);
        try {
            localStorage.removeItem(CART_STORAGE_KEY);
        } catch (removeError) {
            // Si tampoco se puede borrar, el carrito queda vacío en memoria.
        }
        return [];
    }
};

// Guardar carrito en localStorage
const saveCartToStorage = (items) => {
    try {
        localStorage.setItem(
            CART_STORAGE_KEY,
            JSON.stringify({ version: CART_STORAGE_VERSION, items })
        );
    } catch (error) {
        console.error('Error al guardar carrito en localStorage:', error);
    }
};

const initialState = {
    items: loadCartFromStorage(),
    isDrawerOpen: false
};

const cartSlice = createSlice({
    name: 'cart',
    initialState,
    reducers: {
        addToCart: (state, action) => {
            const product = action.payload || {};
            const stock = normalizeStock(product.stock);
            // Sin existencias no se añade nada
            if (stock <= 0) return;

            const requestedQuantity = clampQuantity(product.quantity ?? 1, stock, 1);
            const existingItem = state.items.find(item => item._id === product._id);

            if (existingItem) {
                // Si el producto ya existe, incrementar cantidad sin pasar de las existencias reales
                existingItem.stock = stock;
                existingItem.quantity = Math.min(
                    clampQuantity(existingItem.quantity, stock, 1) + requestedQuantity,
                    stock
                );
            } else {
                // Agregar nuevo producto al carrito
                state.items.push({
                    _id: product._id,
                    name: product.name,
                    price: product.price,
                    image: product.images && product.images.length > 0 ? product.images[0].url : null,
                    stock,
                    quantity: requestedQuantity,
                    brand: product.brand || ''
                });
            }

            saveCartToStorage(state.items);
        },

        removeFromCart: (state, action) => {
            const productId = action.payload;
            state.items = state.items.filter(item => item._id !== productId);
            saveCartToStorage(state.items);
        },

        updateQuantity: (state, action) => {
            const { productId, quantity } = action.payload;
            const item = state.items.find(item => item._id === productId);

            if (item) {
                const stock = normalizeStock(item.stock);
                const requested = toNumber(quantity);
                if (stock <= 0 || requested === null) return;
                // Asegurar que la cantidad esté entre 1 y el stock disponible
                item.quantity = clampQuantity(requested, stock, 1);
                saveCartToStorage(state.items);
            }
        },

        syncCartPricing: (state, action) => {
            const lines = Array.isArray(action.payload) ? action.payload : [];
            const lineByProduct = new Map(lines.map((line) => [String(line.product), line]));
            let changed = false;

            state.items.forEach((item) => {
                const line = lineByProduct.get(String(item._id));
                if (!line) return;

                const unitPrice = toNumber(line.unitPrice);
                if (unitPrice !== null && unitPrice >= 0 && item.price !== unitPrice) {
                    item.price = unitPrice;
                    changed = true;
                }

                const stock = normalizeStock(line.stock);
                if (stock > 0 && item.stock !== stock) {
                    item.stock = stock;
                    changed = true;
                } else if (stock === 0 && item.stock !== 0) {
                    item.stock = 0;
                    changed = true;
                }

                if (item.stock > 0) {
                    const clamped = clampQuantity(item.quantity, item.stock, item.quantity);
                    if (clamped !== item.quantity) {
                        item.quantity = clamped;
                        changed = true;
                    }
                }
            });

            if (changed) {
                saveCartToStorage(state.items);
            }
        },

        clearCart: (state) => {
            state.items = [];
            saveCartToStorage(state.items);
        },

        removeOrderedItems: (state, action) => {
            const ordered = Array.isArray(action.payload) ? action.payload : [];
            const quantityByProduct = new Map();

            ordered.forEach((item) => {
                const productId = item && (item.product && item.product._id ? item.product._id : item.product);
                const quantity = Number(item && item.quantity);
                if (!productId || !Number.isFinite(quantity) || quantity <= 0) return;
                const key = String(productId);
                quantityByProduct.set(key, (quantityByProduct.get(key) || 0) + quantity);
            });

            if (quantityByProduct.size === 0) return;

            state.items = state.items
                .map((item) => {
                    const orderedQuantity = quantityByProduct.get(String(item._id));
                    if (!orderedQuantity) return item;
                    return { ...item, quantity: item.quantity - orderedQuantity };
                })
                .filter((item) => item.quantity > 0);
            saveCartToStorage(state.items);
        },

        toggleDrawer: (state, action) => {
            state.isDrawerOpen = action.payload !== undefined ? action.payload : !state.isDrawerOpen;
        }
    }
});

export const { addToCart, removeFromCart, updateQuantity, syncCartPricing, clearCart, removeOrderedItems, toggleDrawer } = cartSlice.actions;

// Selectores
export const selectCartItems = (state) => state.cart.items;
export const selectCartTotal = (state) => {
    return state.cart.items.reduce((total, item) => total + (item.price * item.quantity), 0);
};
export const selectCartItemsCount = (state) => {
    return state.cart.items.reduce((count, item) => count + item.quantity, 0);
};
export const selectIsDrawerOpen = (state) => state.cart.isDrawerOpen;

export default cartSlice.reducer;
