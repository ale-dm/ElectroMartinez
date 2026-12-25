# Changelog — ElectroMartinez

Cambios por fecha, lo más nuevo arriba.

## 2026-12-25 (barra móvil: cierre del menú y legibilidad)

- Fix #13: en móvil, el menú de la barra se cierra al pulsar cualquier opción que navegue (incluidas las de notificaciones, «Mi Cuenta», «Login», «Register» y «Salir»), al pulsar la opción de la página actual, al abrir el carrito y al volver atrás o adelante con el navegador.
- «Login», «Register» y «Mi Cuenta» llevan `text-white` en la barra, como «Inicio» y «Productos», y conservan el `hover:text-primary`. Sin cambios en `Button` para el resto de la web.
- Comprobado: `(cd client && nice -n 19 npm run build)` en verde; revisión a mano del diff (no hay tests en `client/`).

## 2026-12-25 (carrito: existencias reales y scroll al navegar)

- Fix #7: el carrito guarda las existencias reales (`stock`) y no la cantidad añadida. Al añadir dos veces el mismo producto suma sin pasar de las existencias, y un cambio de cantidad nunca deja 0, negativos ni NaN. Un producto sin existencias no se añade.
- Los carritos guardados con el formato antiguo (stock poco fiable) se descartan al cargar sin error, y el carrito persistido lleva versión. Un JSON roto en `localStorage` tampoco rompe la carga.
- Al cambiar de página con navegación hacia delante se abre arriba del todo; al volver atrás con el navegador no se fuerza el inicio y cambiar filtros o parámetros de la misma página no da saltos.
- Comprobado: `(cd client && nice -n 19 npm run build)` en verde; el reducer de carrito se probó a mano con un script temporal (no hay tests en `client/`).

## 2026-12-25 (skills comunes)

- Las siete skills del proyecto pasan a ser enlaces a una copia común del servidor de trabajo. Lo propio del proyecto (dónde mirar si algo falla, la release y qué es delicado) está en `AGENTS.md`, que ahora es más corto.

## 2026-12-23 (sistema de agentes y guías)

- `AGENTS.md`, skills y agente `programador`: Claude orquesta desde T3 Code y DeepSeek programa.
- `CONTRIBUTING.md`, plantillas de issues y PR, y la rama `developer` para integrar.
- `docs/SIGUIENTES_PASOS.md` y `docs/planificacion/`: estado, errores, deuda y tareas a mano.
- CI con el check `test`: compila la web y revisa la sintaxis del servidor.
