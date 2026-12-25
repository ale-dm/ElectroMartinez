const multer = require('multer');
const path = require('path');

// Configuración de multer para almacenar en memoria
const storage = multer.memoryStorage();

// Filtro para aceptar solo imágenes
const fileFilter = (req, file, cb) => {
    const allowedTypes = /jpeg|jpg|png|gif|webp/;
    const extname = allowedTypes.test(path.extname(file.originalname).toLowerCase());
    const mimetype = allowedTypes.test(file.mimetype);

    if (mimetype && extname) {
        return cb(null, true);
    } else {
        cb(new Error('Solo se permiten archivos de imagen (jpeg, jpg, png, gif, webp)'));
    }
};

// Configuración de multer
const upload = multer({
    storage: storage,
    limits: {
        fileSize: 5 * 1024 * 1024, // 5MB máximo
    },
    fileFilter: fileFilter,
});

const uploadErrorMessage = (err, maxFiles) => {
    if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
            return 'Cada imagen puede ocupar como máximo 5 MB';
        }
        if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
            return maxFiles > 1
                ? `Máximo ${maxFiles} imágenes por guardado`
                : 'Solo se permite una imagen';
        }
        return 'No se pudo procesar la imagen';
    }
    if (err && err.message && err.message.startsWith('Solo se permiten archivos de imagen')) {
        return 'Solo se permiten archivos de imagen (jpeg, jpg, png, gif, webp)';
    }
    return 'No se pudo procesar la imagen';
};

upload.handleError = (maxFiles = 1) => (err, req, res, next) => {
    if (!err) {
        return next();
    }
    return res.status(400).json({ error: uploadErrorMessage(err, maxFiles) });
};

module.exports = upload;
