# Deuda técnica

Lo que **funciona pero está mal resuelto** o puede dar problemas. Los fallos van en [ERRORES.md](ERRORES.md). Al resolver una, se borra de aquí y se apunta en el [CHANGELOG](../CHANGELOG.md). Los ID no se reutilizan.

**Prioridad:** 🔴 alta · 🟠 media · 🟢 baja. **Esfuerzo:** S, M o L.

| ID | Qué | Área | Prioridad | Esfuerzo |
|---|---|---|---|---|
| DT-01 | Avisos moderados de `npm audit` solo en dependencias de desarrollo de `server/` (`jest` → `glob`/`minimatch`); `npm audit --omit=dev` sale limpio | Dependencias | 🟢 | S |
| DT-02 | Dependencias de `client/` con 26 avisos de `npm audit` (2 críticos, 16 altos, 7 moderados, 1 bajo; `vite`, `react-router`, `rollup`, `zod`, entre otros) | Dependencias | 🔴 | M |
