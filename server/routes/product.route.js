const express = require('express');
const router = express.Router();
const Product = require('../models/Product');
const User = require('../models/User');
const auth = require('../middleware/auth');
const optionalAuth = require('../middleware/optionalAuth');
const adminAuth = require('../middleware/adminAuth');
const upload = require('../middleware/upload');
const cloudinary = require('../config/cloudinary');
const productById = require('../middleware/productById');
const { applyProductPricing } = require('../services/pricingService');
const {
    PUBLIC_SORT_FIELDS,
    PUBLIC_FILTER_FIELDS,
    toPublicProduct
} = require('../services/productVisibility');
const _ = require('lodash');

const withCurrentPricing = (products) => {
    const now = new Date();
    if (Array.isArray(products)) {
        return products.map((product) => applyProductPricing(product, now));
    }
    return applyProductPricing(products, now);
};

const withPublicPricing = (products) => {
    const now = new Date();
    if (Array.isArray(products)) {
        return products.map((product) => toPublicProduct(applyProductPricing(product, now)));
    }
    return toPublicProduct(applyProductPricing(products, now));
};

const parsePublicSort = (sortByRaw, orderRaw, defaults) => {
    const sortBy = sortByRaw === undefined ? defaults.sortBy : sortByRaw;
    const order = orderRaw === undefined ? defaults.order : orderRaw;

    if (typeof sortBy !== 'string' || !PUBLIC_SORT_FIELDS.has(sortBy)) {
        return null;
    }
    if (typeof order !== 'string') {
        return null;
    }

    const normalizedOrder = order.toLowerCase();
    if (normalizedOrder !== 'asc' && normalizedOrder !== 'desc') {
        return null;
    }

    return { sortBy, order: normalizedOrder };
};

const isPrimitiveFilterValue = (value) => (
    value === null || ['string', 'number', 'boolean'].includes(typeof value)
);

const isSafeFilterValue = (value) => (
    isPrimitiveFilterValue(value) ||
    (Array.isArray(value) && value.every(isPrimitiveFilterValue))
);

const toFiniteNumber = (value) => {
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value === 'string' && value.trim() !== '') {
        const number = Number(value);
        return Number.isFinite(number) ? number : null;
    }
    return null;
};

const isAdminUser = async (user) => {
    if (!user || !user.id) return false;
    try {
        const found = await User.findById(user.id).select('role').lean();
        return Boolean(found && found.role !== 0);
    } catch (error) {
        return false;
    }
};

// @route   GET api/product/list
// @desc    Get a list of products with filter options
// @access  Public
router.get('/list', async (req, res) => {
    let order = req.query.order ? req.query.order : 'asc';
    let sortBy = req.query.sortBy ? req.query.sortBy : '_id';
    let limit = req.query.limit ? parseInt(req.query.limit) : 6;

    const parsedSort = parsePublicSort(sortBy, order, { sortBy: '_id', order: 'asc' });
    if (!parsedSort) {
        return res.status(400).json({ error: 'Parámetros de orden no válidos' });
    }

    try {
        let products = await Product.find({})
            .populate('category')
            .sort([[parsedSort.sortBy, parsedSort.order]])
            .limit(limit)
            .exec();
        res.json(withPublicPricing(products));
    } catch (error) {
        console.log(error);
        res.status(500).send('Invalid querys');
    }
});

// @route   GET api/product/featured
// @desc    Get featured products
// @access  Public
router.get('/featured', async (req, res) => {
    try {
        let products = await Product.find({ featured: true })
            .populate('category')
            .sort([['createdAt', 'desc']])
            .limit(8)
            .exec();
        res.json(withPublicPricing(products));
    } catch (error) {
        console.log(error);
        res.status(500).send('Error al obtener productos destacados');
    }
});

// @route   GET api/product/by-category/:slug
// @desc    Get products by category slug (includes subcategories)
// @access  Public
router.get('/by-category/:slug', async (req, res) => {
    try {
        const Category = require('../models/Category');
        
        // Buscar la categoría por slug y popular el parent
        const category = await Category.findOne({ slug: req.params.slug }).populate('parent');
        
        if (!category) {
            return res.status(404).json({ error: 'Categoría no encontrada' });
        }

        // Buscar todas las subcategorías de esta categoría
        const subcategories = await Category.find({ parent: category._id, isActive: true });
        
        // IDs de categoría y subcategorías
        const categoryIds = [category._id, ...subcategories.map(sub => sub._id)];
        
        // Buscar productos que pertenezcan a la categoría o sus subcategorías
        const products = await Product.find({ 
            category: { $in: categoryIds },
            isActive: true 
        })
            .populate('category')
            .sort([['createdAt', 'desc']])
            .exec();
        
        res.json({
            category: category,
            subcategories: subcategories,
            products: withPublicPricing(products)
        });
    } catch (error) {
        console.error('Error al obtener productos por categoría:', error);
        res.status(500).send('Error del servidor');
    }
});

// @route   GET api/product/categories
// @desc    Get a list categories of products
// @access  Public
router.get('/categories', async (req, res) => {
    try {
        let categories = await Product.distinct('category');
        if (!categories) {
            return res.status(400).json({
                error: 'Categories not found'
            });
        }
        res.json(categories);

    } catch (error) {
        console.log(error);
        res.status(500).send('Server Error');
    }
});

// @route   POST api/product/filter
// @desc    filter a Product by price and category
// @access  Public
router.post('/filter', async (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    let sortBy = body.sortBy ? body.sortBy : '_id';
    let order = body.order ? body.order : 'desc';
    let limit = body.limit ? parseInt(body.limit) : 100;
    let parsedSkip = parseInt(body.skip, 10);
    let skip = Number.isInteger(parsedSkip) && parsedSkip >= 0 ? parsedSkip : 0;
    let findArgs = {};

    const parsedSort = parsePublicSort(sortBy, order, { sortBy: '_id', order: 'desc' });
    if (!parsedSort) {
        return res.status(400).json({ error: 'Parámetros de orden no válidos' });
    }

    const filtersInput = body.filters === undefined ? {} : body.filters;
    if (!filtersInput || typeof filtersInput !== 'object' || Array.isArray(filtersInput)) {
        return res.status(400).json({ error: 'Filtros no válidos' });
    }

    for (const key of Object.keys(filtersInput)) {
        if (!PUBLIC_FILTER_FIELDS.has(key)) {
            return res.status(400).json({ error: 'Filtro no válido' });
        }

        const value = filtersInput[key];
        if (value === undefined || value === null) {
            continue;
        }

        if (key === 'price') {
            if (!Array.isArray(value) || value.length !== 2) {
                return res.status(400).json({ error: 'Rango de precio no válido' });
            }
            const min = toFiniteNumber(value[0]);
            const max = toFiniteNumber(value[1]);
            if (min === null || max === null) {
                return res.status(400).json({ error: 'Rango de precio no válido' });
            }
            findArgs.price = { $gte: min, $lte: max };
            continue;
        }

        if (!isSafeFilterValue(value)) {
            return res.status(400).json({ error: 'Filtro no válido' });
        }
        if (Array.isArray(value) && value.length === 0) {
            continue;
        }
        findArgs[key] = value;
    }

    try {
        let products = await Product.find(findArgs)
            .select('-photo')
            .populate('category')
            .sort([[parsedSort.sortBy, parsedSort.order]])
            .skip(skip)
            .limit(limit);
        res.json(withPublicPricing(products));
    } catch (error) {
        console.log(error);
        res.status(500).send('Products not found');
    }
});

// @route   GET api/product/search
// @desc    Get a list products by search query
// @access  Public
const MAX_SEARCH_LENGTH = 100;
const MAX_SEARCH_RESULTS = 100;

const ACCENT_CLASSES = {
    a: 'aáàäâã',
    e: 'eéèëê',
    i: 'iíìïî',
    o: 'oóòöôõ',
    u: 'uúùüû',
    n: 'nñ',
    c: 'cç'
};

const buildSearchRegex = (term) => {
    const normalized = term
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();

    const pattern = [...normalized].map((char) => {
        const variants = ACCENT_CLASSES[char];
        if (variants) {
            return `[${variants}]`;
        }
        return char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('');

    return new RegExp(pattern, 'i');
};

router.get('/search', async (req, res) => {
    const { search, limit } = req.query;

    if (search !== undefined && typeof search !== 'string') {
        return res.status(400).json({ error: 'El parámetro de búsqueda no es válido' });
    }

    let maxResults = null;
    if (limit !== undefined) {
        if (typeof limit !== 'string' || !/^\d+$/.test(limit)) {
            return res.status(400).json({ error: 'El límite de búsqueda no es válido' });
        }
        maxResults = Number(limit);
        if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > MAX_SEARCH_RESULTS) {
            return res.status(400).json({ error: 'El límite de búsqueda no es válido' });
        }
    }

    const term = typeof search === 'string' ? search.trim() : '';
    if (!term) {
        return res.json([]);
    }

    if (term.length > MAX_SEARCH_LENGTH) {
        return res.status(400).json({ error: 'El término de búsqueda es demasiado largo' });
    }

    try {
        const searchRegex = buildSearchRegex(term);
        const Category = require('../models/Category');
        const categories = await Category.find({ name: searchRegex }).select('_id').lean();
        const categoryIds = categories.map((category) => category._id);

        const query = {
            isActive: { $ne: false },
            $or: [
                { name: searchRegex },
                { brand: searchRegex },
                ...(categoryIds.length > 0 ? [{ category: { $in: categoryIds } }] : [])
            ]
        };

        let productsQuery = Product.find(query)
            .select('-photo')
            .populate('category');

        if (maxResults !== null) {
            productsQuery = productsQuery.limit(maxResults);
        }

        const products = await productsQuery;

        res.json(withPublicPricing(products));
    } catch (error) {
        console.error('Error al buscar productos:', error);
        res.status(500).json({ error: 'Error al buscar productos' });
    }
});

// @route   POST api/product
// @desc    Create a Product
// @access  Private Admin
router.post('/', auth, adminAuth, upload.array('images', 5), upload.handleError(5), async (req, res) => {
    try {
        const { name, description, price, category } = req.body;

        if (!name || !description || !price || !category) {
            return res.status(400).json({
                error: 'Name, description, price and category are required'
            });
        }

        // Subir imágenes a Cloudinary
        const imageUrls = [];
        if (req.files && req.files.length > 0) {
            for (const file of req.files) {
                const b64 = Buffer.from(file.buffer).toString('base64');
                const dataURI = `data:${file.mimetype};base64,${b64}`;
                
                const result = await cloudinary.uploader.upload(dataURI, {
                    folder: 'electromartinez/products',
                    resource_type: 'image'
                });
                
                imageUrls.push({
                    url: result.secure_url,
                    public_id: result.public_id
                });
            }
        }

        // Parsear campos JSON
        const parseJSON = (field) => {
            try {
                return field ? JSON.parse(field) : undefined;
            } catch (e) {
                console.log('Error parsing JSON field:', field, e.message);
                return field;
            }
        };

        // Convertir a número si existe, sino undefined
        const toNumber = (value) => {
            if (value === undefined || value === null || value === '') return undefined;
            const num = Number(value);
            return isNaN(num) ? undefined : num;
        };

        // Parsear y normalizar discount
        const parseDiscount = (discountField) => {
            if (!discountField) return undefined;
            const discount = parseJSON(discountField);
            if (!discount) return undefined;
            return {
                active: discount.active === true || discount.active === 'true',
                percentage: toNumber(discount.percentage),
                originalPrice: toNumber(discount.originalPrice),
                startDate: discount.startDate || null,
                endDate: discount.endDate || null
            };
        };

        const product = new Product({
            name,
            description,
            price: toNumber(price),
            category,
            images: imageUrls,
            
            // Campos básicos opcionales
            sku: req.body.sku,
            brand: req.body.brand,
            manufacturer: req.body.manufacturer,
            model: req.body.model,
            condition: req.body.condition || 'nuevo',
            
            // Stock
            quantity: toNumber(req.body.quantity) || 0,
            minStock: toNumber(req.body.minStock) || 5,
            maxStock: toNumber(req.body.maxStock),
            availability: req.body.availability || 'en-stock',
            warehouseLocation: req.body.warehouseLocation,
            supplier: req.body.supplier,
            restockDays: toNumber(req.body.restockDays),
            
            // Descuentos y precios
            discount: parseDiscount(req.body.discount),
            costPrice: toNumber(req.body.costPrice),
            wholesalePrice: toNumber(req.body.wholesalePrice),
            
            // Arrays
            specifications: parseJSON(req.body.specifications) || [],
            highlights: parseJSON(req.body.highlights) || [],
            packageContents: parseJSON(req.body.packageContents) || [],
            tags: parseJSON(req.body.tags) || [],
            colors: parseJSON(req.body.colors) || [],
            sizes: parseJSON(req.body.sizes) || [],
            connectivity: parseJSON(req.body.connectivity) || [],
            
            // Variantes
            material: req.body.material,
            
            // Dimensiones
            weight: toNumber(req.body.weight),
            dimensions: parseJSON(req.body.dimensions),
            
            // Envío
            shipping: req.body.shipping === 'true' || req.body.shipping === true,
            freeShipping: req.body.freeShipping === 'true' || req.body.freeShipping === true,
            deliveryTime: req.body.deliveryTime,
            isFragile: req.body.isFragile === 'true' || req.body.isFragile === true,
            requiresInstallation: req.body.requiresInstallation === 'true' || req.body.requiresInstallation === true,
            
            // Características técnicas
            energyClass: req.body.energyClass,
            warranty: req.body.warranty,
            operatingSystem: req.body.operatingSystem,
            processor: req.body.processor,
            ram: req.body.ram,
            storage: req.body.storage,
            powerConsumption: req.body.powerConsumption,
            
            // Otros
            featured: req.body.featured === 'true' || req.body.featured === true,
            badge: req.body.badge,
            videoUrl: req.body.videoUrl,
            manualPdfUrl: req.body.manualPdfUrl,
            usageType: req.body.usageType,
            productLine: req.body.productLine,
            secondaryCategory: req.body.secondaryCategory,
            
            // SEO
            seo: parseJSON(req.body.seo),
            
            isActive: req.body.isActive !== 'false'
        });

        await product.save();
        res.json({ message: 'Product Created Successfully', product: withCurrentPricing(product) });
    } catch (error) {
        console.error('Error creating product:', error);
        console.error('Error details:', error.message);
        res.status(500).json({ error: 'Error al guardar el producto' });
    }
});

// @route   GET api/product/recommendations
// @desc    Get personalized product recommendations
// @access  Private
router.get('/recommendations', auth, async (req, res) => {
    try {
        const ViewedProduct = require('../models/ViewedProduct');
        const Order = require('../models/Order');

        // Obtener productos vistos recientemente (últimos 30 días)
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
        const viewedProducts = await ViewedProduct.find({
            user: req.user.id,
            lastViewed: { $gte: thirtyDaysAgo }
        })
            .populate('product', 'category')
            .sort({ lastViewed: -1, viewCount: -1 })
            .limit(10);

        // Obtener productos de pedidos pasados
        const orders = await Order.find({
            user: req.user.id
        })
            .populate('items.product', 'category')
            .sort({ createdAt: -1 })
            .limit(5);

        // Extraer categorías favoritas
        const categoryMap = {};

        viewedProducts.forEach(vp => {
            if (vp.product && vp.product.category) {
                const catId = vp.product.category.toString();
                categoryMap[catId] = (categoryMap[catId] || 0) + vp.viewCount;
            }
        });

        orders.forEach(order => {
            order.items.forEach(item => {
                if (item.product && item.product.category) {
                    const catId = item.product.category.toString();
                    categoryMap[catId] = (categoryMap[catId] || 0) + 3; // Mayor peso a compras
                }
            });
        });

        // Ordenar categorías por relevancia
        const topCategories = Object.entries(categoryMap)
            .sort(([, a], [, b]) => b - a)
            .slice(0, 3)
            .map(([catId]) => catId);

        // IDs de productos ya vistos/comprados (para excluir)
        const excludeIds = [
            ...viewedProducts.map(vp => vp.product?._id).filter(Boolean),
            ...orders.flatMap(o => o.items.map(i => i.product?._id)).filter(Boolean)
        ];

        // Buscar productos recomendados
        let recommendations = [];

        if (topCategories.length > 0) {
            recommendations = await Product.find({
                category: { $in: topCategories },
                _id: { $nin: excludeIds },
                isActive: true,
                quantity: { $gt: 0 }
            })
                .populate('category')
                .sort({ createdAt: -1 })
                .limit(12);
        }

        // Si no hay suficientes recomendaciones, añadir productos populares
        if (recommendations.length < 8) {
            const popular = await Product.find({
                _id: { $nin: [...excludeIds, ...recommendations.map(r => r._id)] },
                isActive: true,
                quantity: { $gt: 0 }
            })
                .populate('category')
                .sort({ createdAt: -1 })
                .limit(12 - recommendations.length);

            recommendations = [...recommendations, ...popular];
        }

        res.json(withPublicPricing(recommendations));
    } catch (error) {
        console.error('Error getting recommendations:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

// @route   GET api/product/recently-viewed
// @desc    Get user's recently viewed products
// @access  Private
router.get('/recently-viewed', auth, async (req, res) => {
    try {
        const ViewedProduct = require('../models/ViewedProduct');
        const limit = parseInt(req.query.limit) || 8;

        const viewed = await ViewedProduct.find({ user: req.user.id })
            .populate({
                path: 'product',
                populate: { path: 'category' }
            })
            .sort({ lastViewed: -1 })
            .limit(limit);

        const products = viewed
            .map(v => v.product)
            .filter(p => p && p.isActive);

        res.json(withPublicPricing(products));
    } catch (error) {
        console.error('Error getting recently viewed:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

// @route   GET api/product/:productId
// @desc    Get a Product information (administradores ven los campos internos)
// @access  Public
router.get('/:productId', optionalAuth, productById, async (req, res) => {
    const admin = await isAdminUser(req.user);
    if (admin) {
        return res.json(req.product);
    }
    return res.json(toPublicProduct(req.product));
});



// @route   DELETE api/product/:productId
// @desc    Delete a Product
// @access  Private Admin
router.delete('/:productId', auth, adminAuth, productById, async (req, res) => {
    let product = req.product;
    try {
        // Eliminar imágenes de Cloudinary
        if (product.images && product.images.length > 0) {
            for (const image of product.images) {
                await cloudinary.uploader.destroy(image.public_id);
            }
        }

        const productName = product.name;
        await product.deleteOne();
        res.json({
            message: `${productName} deleted successfully`
        });
    } catch (error) {
        console.log(error);
        res.status(500).send('Server error');
    }
});

// @route   PUT api/product/:productId
// @desc    Update Single product
// @access  Private Admin
router.put('/:productId', auth, adminAuth, productById, upload.array('images', 5), upload.handleError(5), async (req, res) => {
    try {
        let product = req.product;

        // Parsear campos JSON
        const parseJSON = (field) => {
            try {
                return field ? JSON.parse(field) : undefined;
            } catch (e) {
                console.log('Error parsing JSON field:', field, e.message);
                return field;
            }
        };

        // Convertir a número si existe, sino undefined
        const toNumber = (value) => {
            if (value === undefined || value === null || value === '') return undefined;
            const num = Number(value);
            return isNaN(num) ? undefined : num;
        };

        // Parsear y normalizar discount
        const parseDiscount = (discountField) => {
            if (!discountField) return undefined;
            const discount = parseJSON(discountField);
            if (!discount) return undefined;
            return {
                active: discount.active === true || discount.active === 'true',
                percentage: toNumber(discount.percentage),
                originalPrice: toNumber(discount.originalPrice),
                startDate: discount.startDate || null,
                endDate: discount.endDate || null
            };
        };

        // Actualizar campos básicos
        if (req.body.name) product.name = req.body.name;
        if (req.body.description) product.description = req.body.description;
        if (req.body.price !== undefined) product.price = toNumber(req.body.price);
        if (req.body.category) product.category = req.body.category;
        
        // Campos básicos opcionales
        if (req.body.sku !== undefined) product.sku = req.body.sku;
        if (req.body.brand !== undefined) product.brand = req.body.brand;
        if (req.body.manufacturer !== undefined) product.manufacturer = req.body.manufacturer;
        if (req.body.model !== undefined) product.model = req.body.model;
        if (req.body.condition !== undefined) product.condition = req.body.condition;
        
        // Stock
        if (req.body.quantity !== undefined) product.quantity = toNumber(req.body.quantity);
        if (req.body.minStock !== undefined) product.minStock = toNumber(req.body.minStock);
        if (req.body.maxStock !== undefined) product.maxStock = toNumber(req.body.maxStock);
        if (req.body.availability !== undefined) product.availability = req.body.availability;
        if (req.body.warehouseLocation !== undefined) product.warehouseLocation = req.body.warehouseLocation;
        if (req.body.supplier !== undefined) product.supplier = req.body.supplier;
        if (req.body.restockDays !== undefined) product.restockDays = toNumber(req.body.restockDays);
        
        // Descuentos y precios
        if (req.body.discount !== undefined) product.discount = parseDiscount(req.body.discount);
        if (req.body.costPrice !== undefined) product.costPrice = toNumber(req.body.costPrice);
        if (req.body.wholesalePrice !== undefined) product.wholesalePrice = toNumber(req.body.wholesalePrice);
        
        // Arrays - siempre actualizar (permite vaciar arrays)
        if (req.body.specifications !== undefined) product.specifications = parseJSON(req.body.specifications) || [];
        if (req.body.highlights !== undefined) product.highlights = parseJSON(req.body.highlights) || [];
        if (req.body.packageContents !== undefined) product.packageContents = parseJSON(req.body.packageContents) || [];
        if (req.body.tags !== undefined) product.tags = parseJSON(req.body.tags) || [];
        if (req.body.colors !== undefined) product.colors = parseJSON(req.body.colors) || [];
        if (req.body.sizes !== undefined) product.sizes = parseJSON(req.body.sizes) || [];
        if (req.body.connectivity !== undefined) product.connectivity = parseJSON(req.body.connectivity) || [];
        
        // Variantes
        if (req.body.material !== undefined) product.material = req.body.material;
        
        // Dimensiones
        if (req.body.weight !== undefined) product.weight = toNumber(req.body.weight);
        if (req.body.dimensions !== undefined) product.dimensions = parseJSON(req.body.dimensions);
        
        // Envío
        if (req.body.shipping !== undefined) product.shipping = req.body.shipping === 'true' || req.body.shipping === true;
        if (req.body.freeShipping !== undefined) product.freeShipping = req.body.freeShipping === 'true' || req.body.freeShipping === true;
        if (req.body.deliveryTime !== undefined) product.deliveryTime = req.body.deliveryTime;
        if (req.body.isFragile !== undefined) product.isFragile = req.body.isFragile === 'true' || req.body.isFragile === true;
        if (req.body.requiresInstallation !== undefined) product.requiresInstallation = req.body.requiresInstallation === 'true' || req.body.requiresInstallation === true;
        
        // Características técnicas
        if (req.body.energyClass !== undefined) product.energyClass = req.body.energyClass;
        if (req.body.warranty !== undefined) product.warranty = req.body.warranty;
        if (req.body.operatingSystem !== undefined) product.operatingSystem = req.body.operatingSystem;
        if (req.body.processor !== undefined) product.processor = req.body.processor;
        if (req.body.ram !== undefined) product.ram = req.body.ram;
        if (req.body.storage !== undefined) product.storage = req.body.storage;
        if (req.body.powerConsumption !== undefined) product.powerConsumption = req.body.powerConsumption;
        
        // Otros
        if (req.body.featured !== undefined) product.featured = req.body.featured === 'true' || req.body.featured === true;
        if (req.body.badge !== undefined) product.badge = req.body.badge;
        if (req.body.videoUrl !== undefined) product.videoUrl = req.body.videoUrl;
        if (req.body.manualPdfUrl !== undefined) product.manualPdfUrl = req.body.manualPdfUrl;
        if (req.body.usageType !== undefined) product.usageType = req.body.usageType;
        if (req.body.productLine !== undefined) product.productLine = req.body.productLine;
        if (req.body.secondaryCategory !== undefined) product.secondaryCategory = req.body.secondaryCategory;
        
        // SEO
        if (req.body.seo !== undefined) product.seo = parseJSON(req.body.seo);
        
        if (req.body.isActive !== undefined) product.isActive = req.body.isActive !== 'false';

        // Eliminar imágenes específicas si se solicita
        if (req.body.removeImages) {
            const imagesToRemove = Array.isArray(req.body.removeImages) ? req.body.removeImages : JSON.parse(req.body.removeImages);
            for (const publicId of imagesToRemove) {
                await cloudinary.uploader.destroy(publicId);
                product.images = product.images.filter(img => img.public_id !== publicId);
            }
        }

        // Subir nuevas imágenes
        if (req.files && req.files.length > 0) {
            for (const file of req.files) {
                const b64 = Buffer.from(file.buffer).toString('base64');
                const dataURI = `data:${file.mimetype};base64,${b64}`;
                
                const result = await cloudinary.uploader.upload(dataURI, {
                    folder: 'electromartinez/products',
                    resource_type: 'image'
                });
                
                product.images.push({
                    url: result.secure_url,
                    public_id: result.public_id
                });
            }
        }

        let productDetails = await product.save();
        res.json(withCurrentPricing(productDetails));
    } catch (error) {
        console.error('Error updating product:', error);
        console.error('Error details:', error.message);
        res.status(500).json({ error: 'Error al actualizar el producto' });
    }
});

// @route   POST api/product/:id/view
// @desc    Track product view (for logged users)
// @access  Private
router.post('/:id/view', auth, async (req, res) => {
    try {
        const ViewedProduct = require('../models/ViewedProduct');
        
        const existing = await ViewedProduct.findOne({
            user: req.user.id,
            product: req.params.id
        });

        if (existing) {
            existing.viewCount += 1;
            existing.lastViewed = Date.now();
            await existing.save();
        } else {
            await ViewedProduct.create({
                user: req.user.id,
                product: req.params.id
            });
        }

        res.json({ message: 'View tracked' });
    } catch (error) {
        console.error('Error tracking view:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

router.param("productId", productById);

module.exports = router;
