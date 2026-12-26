const express = require('express');
const router = express.Router();
const Category = require('../models/Category');
const auth = require('../middleware/auth');
const adminAuth = require('../middleware/adminAuth');
const categoryById = require('../middleware/categoryById');
const { check, validationResult } = require('express-validator');
const upload = require('../middleware/upload');
const cloudinary = require('cloudinary').v2;

// @route   POST api/category
// @desc    Create Category
// @access  Private Admin
router.post('/', auth, adminAuth, upload.single('image'), upload.handleError(1), [
    check('name', 'Name is required').isString().trim().not().isEmpty()
], async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        return res.status(400).json({
            error: errors.array()[0].msg
        });
    }

    const { name, description, parent, order, isActive } = req.body;
    try {
        let category = await Category.findOne({ name });

        if (category) {
            return res.status(403).json({
                error: 'Category already exist'
            });
        }

        let imageData = null;
        if (req.file) {
            // Subir imagen a Cloudinary
            const result = await new Promise((resolve, reject) => {
                const uploadStream = cloudinary.uploader.upload_stream(
                    { folder: 'categories' },
                    (error, result) => {
                        if (error) {
                            reject(error);
                        } else {
                            resolve(result);
                        }
                    }
                );
                uploadStream.end(req.file.buffer);
            });
            
            imageData = {
                url: result.secure_url,
                public_id: result.public_id
            };
        }

        const newCategory = new Category({ 
            name, 
            description,
            parent: parent || null,
            image: imageData,
            order: Number(order) || 0,
            isActive: isActive === 'true' || isActive === true
        });
        category = await newCategory.save();
        res.json(category);
    } catch (error) {
        console.error('Error creando categoría:', error);
        res.status(500).json({ error: 'Error al crear la categoría' });
    }
});

// @route   GET api/category/all
// @desc    Get all categories with hierarchy
// @access  Public
router.get('/all', async (req, res) => {
    try {
        let data = await Category.find({}).populate('parent', 'name').sort({ order: 1, name: 1 });
        res.json(data);
    } catch (error) {
        console.log(error);
        res.status(500).send('Server error');
    }
});

// @route   GET api/category/tree
// @desc    Get categories in tree structure
// @access  Public
router.get('/tree', async (req, res) => {
    try {
        // Obtener categorías raíz (sin parent)
        const rootCategories = await Category.find({ parent: null }).sort({ order: 1, name: 1 });
        
        // Función recursiva para construir árbol
        const buildTree = async (parentId) => {
            const children = await Category.find({ parent: parentId }).sort({ order: 1, name: 1 });
            return Promise.all(children.map(async (child) => ({
                ...child.toObject(),
                children: await buildTree(child._id)
            })));
        };

        const tree = await Promise.all(rootCategories.map(async (root) => ({
            ...root.toObject(),
            children: await buildTree(root._id)
        })));

        res.json(tree);
    } catch (error) {
        console.log(error);
        res.status(500).send('Server error');
    }
});

// @route   GET api/category/:categoryId
// @desc    Get Single category
// @access  Public
router.get('/:categoryId', categoryById, async (req, res) => {
    res.json(req.category);
});

// @route   PUT api/category/:categoryId
// @desc    Update Single category
// @access  Private Admin
router.put('/:categoryId', auth, adminAuth, upload.single('image'), upload.handleError(1), categoryById, async (req, res) => {
    let category = req.category;
    
    const { name, description, parent, order, isActive, removeImage } = req.body;

    if (
        (name !== undefined && name !== null && typeof name !== 'string') ||
        (parent !== undefined && parent !== null && typeof parent !== 'string')
    ) {
        return res.status(400).json({ error: 'Datos de categoría no válidos' });
    }
    
    if (name) category.name = name.trim();
    if (description !== undefined) category.description = description;
    if (parent !== undefined) category.parent = parent || null;
    if (order !== undefined) category.order = Number(order);
    if (isActive !== undefined) {
        category.isActive = isActive === 'true' || isActive === true;
    }

    try {
        // Si se sube una nueva imagen
        if (req.file) {
            // Eliminar imagen antigua de Cloudinary si existe
            if (category.image && category.image.public_id) {
                await cloudinary.uploader.destroy(category.image.public_id);
            }

            // Subir nueva imagen
            const result = await new Promise((resolve, reject) => {
                const uploadStream = cloudinary.uploader.upload_stream(
                    { folder: 'categories' },
                    (error, result) => {
                        if (error) {
                            reject(error);
                        } else {
                            resolve(result);
                        }
                    }
                );
                uploadStream.end(req.file.buffer);
            });
            
            category.image = {
                url: result.secure_url,
                public_id: result.public_id
            };
        } else if ((removeImage === 'true' || removeImage === true) && category.image) {
            if (category.image.public_id) {
                try {
                    await cloudinary.uploader.destroy(category.image.public_id);
                } catch (destroyError) {
                    console.error('Error eliminando imagen antigua:', destroyError);
                }
            }
            category.image = null;
        }

        category = await category.save();
        res.json(category);
    } catch (error) {
        console.error('Error actualizando categoría:', error);
        res.status(500).json({ error: 'Error al actualizar la categoría' });
    }
});

// @route   DELETE api/category/:categoryId
// @desc    Delete Single category
// @access  Private Admin
router.delete('/:categoryId', auth, adminAuth, categoryById, async (req, res) => {
    let category = req.category;
    try {
        let deletedCategory = await category.remove();
        res.json({
            message: `${deletedCategory.name} deleted successfully`
        });
    } catch (error) {
        console.log(error.message);
        res.status(500).send('Server error');
    }
});

module.exports = router;
