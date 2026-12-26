// Campos de gestión: el panel de administración los ve, pero la API pública y de cliente no.
const INTERNAL_PRODUCT_FIELDS = [
    'costPrice',
    'wholesalePrice',
    'supplier',
    'warehouseLocation',
    'minStock',
    'maxStock',
    'restockDays'
];

// Campos que se pueden usar para ordenar desde las rutas públicas.
const PUBLIC_SORT_FIELDS = new Set([
    '_id',
    'name',
    'price',
    'finalPrice',
    'createdAt',
    'updatedAt',
    'rating.average',
    'sold',
    'views'
]);

// Campos que se pueden usar como filtro desde las rutas públicas.
const PUBLIC_FILTER_FIELDS = new Set([
    'category',
    'brand',
    'manufacturer',
    'model',
    'condition',
    'availability',
    'price',
    'tags',
    'colors',
    'sizes',
    'rating',
    'shipping',
    'freeShipping',
    'featured',
    'isActive',
    'badge',
    'usageType',
    'productLine',
    'energyClass',
    'sku',
    'name'
]);

const toPlainProduct = (product) => {
    if (!product) return product;
    if (typeof product.toObject === 'function') {
        return product.toObject();
    }
    return { ...product };
};

const toPublicProduct = (product) => {
    if (!product) return product;
    if (Array.isArray(product)) {
        return product.map(toPublicProduct);
    }

    const plain = toPlainProduct(product);
    for (const field of INTERNAL_PRODUCT_FIELDS) {
        delete plain[field];
    }
    return plain;
};

module.exports = {
    INTERNAL_PRODUCT_FIELDS,
    PUBLIC_SORT_FIELDS,
    PUBLIC_FILTER_FIELDS,
    toPublicProduct
};
