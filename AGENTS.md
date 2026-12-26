# ElectroMartinez — instrucciones del proyecto

Tienda en línea de electrodomésticos: catálogo, carrito, pagos con Stripe Checkout (solo modo de prueba), facturas y panel de administración. MongoDB con Mongoose, Express y React con Vite, Redux y Tailwind. Todo en español.

- `server/`: API de Express (`routes/`, `models/`, `middleware/`, `services/`, `config/`) y tests en `__tests__/`.
- `client/`: web de React. Se publica en Vercel (`client/vercel.json`).

## Quién hace qué

Se trabaja desde T3 Code con dos papeles:

- **Claude, orquestador**: habla con el usuario, decide y encarga con la skill `tarea`. No escribe código, ni usa subagentes de Claude salvo que el usuario los pida.
- **DeepSeek, `programador`** (`.opencode/agents/programador.md`, en OpenCode Go): hace la tarea entera, de buscar a abrir la PR.

Para un cambio evidente, el usuario puede hablar directamente con el `programador`, sin Claude. Delicado, a revisar entero: pagos, pedidos, sesión o permisos.

## Skills

Viven en `.claude/skills/` y las leen Claude Code y OpenCode. Quien hace el trabajo carga las que toquen antes de editar, y solo esas.

Las de la tabla son comunes a varios proyectos: enlaces a la copia del servidor donde se trabaja (`/home/dev/skills-comunes`), y se cambian allí. Fuera de él no están: sigue `CONTRIBUTING.md`.

| Tema | Skill |
|---|---|
| Encargar una tarea de principio a fin (solo Claude) | `tarea` |
| Investigar un fallo (solo Claude) | `fallo` |
| Apuntar una idea como issue (solo Claude) | `idea` |
| Pruebas manuales pendientes (solo Claude) | `probar` |
| Documentación (y al cerrar cualquier cambio) | `docs-proyecto` |
| Rama, commit y PR | `git-pr` |
| Release, versión, tag, subir a `main` | `release` |

Crea una skill técnica cuando un tema tenga reglas que se repiten o un fallo que ya ha pasado dos veces, no antes. Añade aquí su fila.

## Dónde mirar

- `docs/SIGUIENTES_PASOS.md`: estado, prioridades y decisiones abiertas. `docs/planificacion/ERRORES.md` y `DEUDA_TECNICA.md`: problemas conocidos. `TAREAS.md`: lo que hay que hacer o probar a mano.
- `docs/CHANGELOG.md`: qué ha cambiado. `CONTRIBUTING.md`: ramas, PR y releases.
- `README.md`: funciones, variables de entorno, despliegue y problemas habituales.
- `server/config/index.env.example` y los `.env.example`: variables.

Si un dato importa, compruébalo en el código: la documentación puede ir por detrás.

## Reglas

- El precio y el total se calculan en el servidor con los datos de la base: nunca se fía de lo que manda el navegador.
- Un pedido se da por pagado solo con la confirmación de la pasarela.
- Toda ruta de administración pasa por los `middleware/` de sesión y rol, y la entrada se valida.
- `client/.npmrc` usa `legacy-peer-deps`: hace falta para instalar.

## Comprobar

`(cd client && nice -n 19 npm run build)` y, si tocas `server/`, `(cd server && nice -n 19 npm test)`. Las pruebas usan MongoDB en memoria y claves inventadas (`server/pruebas/`): no necesitan `.env`. El CI pasa las dos cosas.

`npm run lint` de `client/` no tiene configuración (E-02): no lo des por pasado.

## Si algo falla

El registro del servidor donde esté publicado y el panel de la pasarela de pago. Pide el número de pedido, no los datos de la persona.

## Release

La versión está en `client/package.json` y `server/package.json`. Subir a `main` puede publicar la web en Vercel.

## Antes de dar un cambio por terminado

- ¿Puede alguien pagar menos, ver el pedido de otra persona o entrar en administración?
- ¿Y si la pasarela avisa dos veces (sin doble pedido ni doble cobro) o no avisa?
- ¿Y si el producto se queda sin existencias a la mitad?
- ¿Se valida la entrada, y ningún error enseña datos internos?
- La compilación en verde y qué se ha probado a mano.
- El cambio, en `docs/CHANGELOG.md`.
- En la PR, una línea por cada punto que aplique.

## Seguridad

- Pagos siempre con claves de prueba. Nunca con las reales.
- En los ejemplos de configuración, valores claramente inventados.
- No leas, imprimas ni subas secretos: `.env` no, `.env.example` sí.
- Nada de `git reset --hard`, `git clean`, borrados recursivos ni publicar paquetes sin permiso explícito.
- Nunca push directo a `main` ni a `developer`. No despliegues si no te lo piden.
