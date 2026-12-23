# Errores conocidos

Fallos concretos **sin corregir**. Al corregir uno, se borra de aquí y se apunta en el [CHANGELOG](../CHANGELOG.md). Lo que funciona pero está mal resuelto va en [DEUDA_TECNICA.md](DEUDA_TECNICA.md).

**Gravedad:** 🔴 pierde dinero o datos · 🟠 comportamiento incorrecto · 🟢 detalle.

| ID | Error | Área | Gravedad | Falta |
|---|---|---|---|---|
| E-01 | Los tests de `server/` no arrancan sin `STRIPE_SECRET_KEY`; con una clave inventada pasan 5 de 9 y el resto necesita MongoDB | Tests | 🟠 | Clave falsa y MongoDB en memoria para los tests |
| E-02 | `npm run lint` de `client/` falla: ESLint 9 no encuentra `eslint.config.js` | Lint | 🟢 | Crear la configuración |
