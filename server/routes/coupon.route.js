const express = require('express');
const router = express.Router();
const Coupon = require('../models/Coupon');
const auth = require('../middleware/auth');
const User = require('../models/User');
const { validateCouponDiscountValue } = require('../services/pricingService');

const validationErrorMessage = (error) => {
    if (error && error.name === 'ValidationError' && error.errors) {
        const first = Object.values(error.errors)[0];
        if (first && first.message) return first.message;
    }
    return null;
};

// Middleware para verificar si es admin
const isAdmin = async (req, res, next) => {
    try {
        const user = await User.findById(req.user.id);
        if (user && user.role === 1) {  // role es Number (1 = admin)
            next();
        } else {
            res.status(403).json({
                success: false,
                message: 'Acceso denegado. Se requiere rol de administrador'
            });
        }
    } catch (error) {
        res.status(500).json({
            success: false,
            message: 'Error al verificar permisos'
        });
    }
};

const hasMongoOperatorKey = (value) => {
    if (Array.isArray(value)) return value.some(hasMongoOperatorKey);
    if (!value || typeof value !== 'object') return false;
    return Object.keys(value).some((key) => (
        key.startsWith('$') ||
        key.includes('.') ||
        hasMongoOperatorKey(value[key])
    ));
};

const isPlainCouponBody = (body) => (
    body &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    !hasMongoOperatorKey(body)
);

// @route   POST /api/coupon/validate
// @desc    Validar cupón
// @access  Public
router.post('/validate', async (req, res) => {
    try {
        const { code, subtotal } = req.body || {};

        if (typeof code !== 'string' || !code || !subtotal || typeof subtotal === 'object' || typeof subtotal === 'boolean' || !Number.isFinite(Number(subtotal))) {
            return res.status(400).json({
                success: false,
                message: 'Código y subtotal son obligatorios'
            });
        }

        // Buscar cupón
        const coupon = await Coupon.findOne({ code: code.toUpperCase() });

        if (!coupon) {
            return res.status(404).json({
                success: false,
                message: 'Cupón no encontrado'
            });
        }

        // Verificar validez
        const validation = coupon.isValid();
        if (!validation.valid) {
            return res.status(400).json({
                success: false,
                message: validation.message
            });
        }

        // Calcular descuento
        const discountResult = coupon.calculateDiscount(subtotal);

        if (!discountResult.applicable) {
            return res.status(400).json({
                success: false,
                message: discountResult.message
            });
        }

        res.json({
            success: true,
            coupon: {
                code: coupon.code,
                type: coupon.type,
                discount: coupon.discount,
                description: coupon.description
            },
            discountAmount: discountResult.discount,
            message: discountResult.message
        });

    } catch (error) {
        console.error('Error validando cupón:', error);
        res.status(500).json({
            success: false,
            message: 'Error al validar el cupón'
        });
    }
});

// @route   GET /api/coupon/admin
// @desc    Listar todos los cupones (Admin)
// @access  Private/Admin
router.get('/admin', auth, isAdmin, async (req, res) => {
    try {
        const coupons = await Coupon.find()
            .sort({ createdAt: -1 })
            .populate('createdBy', 'name email');

        res.json({
            success: true,
            count: coupons.length,
            coupons
        });

    } catch (error) {
        console.error('Error obteniendo cupones:', error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener cupones'
        });
    }
});

// @route   POST /api/coupon/admin
// @desc    Crear cupón (Admin)
// @access  Private/Admin
router.post('/admin', auth, isAdmin, async (req, res) => {
    try {
        if (!isPlainCouponBody(req.body)) {
            return res.status(400).json({
                success: false,
                message: 'Datos del cupón no válidos'
            });
        }

        const couponType = req.body.type === undefined ? 'percentage' : req.body.type;
        const discountCheck = validateCouponDiscountValue(couponType, req.body.discount);
        if (!discountCheck.valid) {
            return res.status(400).json({
                success: false,
                message: discountCheck.message
            });
        }

        const couponData = {
            ...req.body,
            createdBy: req.user._id
        };

        const coupon = await Coupon.create(couponData);

        res.status(201).json({
            success: true,
            coupon,
            message: 'Cupón creado exitosamente'
        });

    } catch (error) {
        console.error('Error creando cupón:', error);
        
        if (error.code === 11000) {
            return res.status(400).json({
                success: false,
                message: 'Ya existe un cupón con ese código'
            });
        }

        const validationMessage = validationErrorMessage(error);
        if (validationMessage) {
            return res.status(400).json({
                success: false,
                message: validationMessage
            });
        }

        res.status(500).json({
            success: false,
            message: 'Error al crear el cupón'
        });
    }
});

// @route   GET /api/coupon/admin/:id
// @desc    Obtener cupón por ID (Admin)
// @access  Private/Admin
router.get('/admin/:id', auth, isAdmin, async (req, res) => {
    try {
        const coupon = await Coupon.findById(req.params.id)
            .populate('createdBy', 'name email')
            .populate('applicableCategories', 'name')
            .populate('applicableBrands', 'name');

        if (!coupon) {
            return res.status(404).json({
                success: false,
                message: 'Cupón no encontrado'
            });
        }

        res.json({
            success: true,
            coupon
        });

    } catch (error) {
        console.error('Error obteniendo cupón:', error);
        res.status(500).json({
            success: false,
            message: 'Error al obtener el cupón'
        });
    }
});

// @route   PUT /api/coupon/admin/:id
// @desc    Actualizar cupón (Admin)
// @access  Private/Admin
router.put('/admin/:id', auth, isAdmin, async (req, res) => {
    try {
        if (!isPlainCouponBody(req.body)) {
            return res.status(400).json({
                success: false,
                message: 'Datos del cupón no válidos'
            });
        }

        let coupon = await Coupon.findById(req.params.id);

        if (!coupon) {
            return res.status(404).json({
                success: false,
                message: 'Cupón no encontrado'
            });
        }

        const couponType = req.body.type === undefined ? coupon.type : req.body.type;
        const nextDiscount = req.body.discount === undefined ? coupon.discount : req.body.discount;
        const discountCheck = validateCouponDiscountValue(couponType, nextDiscount);
        if (!discountCheck.valid) {
            return res.status(400).json({
                success: false,
                message: discountCheck.message
            });
        }

        coupon.set(req.body);
        await coupon.save();

        res.json({
            success: true,
            coupon,
            message: 'Cupón actualizado exitosamente'
        });

    } catch (error) {
        console.error('Error actualizando cupón:', error);

        if (error.code === 11000) {
            return res.status(400).json({
                success: false,
                message: 'Ya existe un cupón con ese código'
            });
        }

        const validationMessage = validationErrorMessage(error);
        if (validationMessage) {
            return res.status(400).json({
                success: false,
                message: validationMessage
            });
        }

        res.status(500).json({
            success: false,
            message: 'Error al actualizar el cupón'
        });
    }
});

// @route   DELETE /api/coupon/admin/:id
// @desc    Eliminar cupón (Admin)
// @access  Private/Admin
router.delete('/admin/:id', auth, isAdmin, async (req, res) => {
    try {
        const coupon = await Coupon.findById(req.params.id);

        if (!coupon) {
            return res.status(404).json({
                success: false,
                message: 'Cupón no encontrado'
            });
        }

        await coupon.deleteOne();

        res.json({
            success: true,
            message: 'Cupón eliminado exitosamente'
        });

    } catch (error) {
        console.error('Error eliminando cupón:', error);
        res.status(500).json({
            success: false,
            message: 'Error al eliminar el cupón'
        });
    }
});

module.exports = router;
