const jwt = require('jsonwebtoken');

// Sesión opcional: si hay token válido lo deja en req.user; si falta o no vale,
// la petición sigue como anónima para las rutas públicas.
module.exports = function(req, res, next) {
    const token = req.header('x-auth-token');
    if (!token) return next();

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (decoded && decoded.user) {
            req.user = decoded.user;
        }
    } catch (error) {
        // Token opcional no válido: se trata como anónimo.
    }
    return next();
};
