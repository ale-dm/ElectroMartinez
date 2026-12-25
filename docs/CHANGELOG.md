# Changelog — ElectroMartinez

Cambios por fecha, lo más nuevo arriba.

## 2026-12-25 (demostración: aviso, factura y datos ficticios)

- Feature #42: `DemoBanner` en todas las rutas (tienda, sesión, pago y panel de administración), dentro del flujo encima de la barra: «Demostración: esta web no vende ni cobra. No introduzcas datos reales.». Sin posición fija ni superposición: medido con `agent-browser` a 320×568, 568×320 y 1280×800, con el menú móvil de la tienda y del panel abiertos, la barra lateral de administración y la cesta: el aviso queda encima de la cabecera (58 px de alto a 320, 38 px apaisado y 42 px a 1280), sin solaparse con botones ni menús y con `scrollWidth` = ancho de pantalla. La cesta y los modales (z-index 50) quedan por encima.
- La factura PDF (`server/services/pdfService.js`) lleva la marca «DEMOSTRACIÓN — SIN VALIDEZ» en la cabecera, en cada página y en el pie, también en facturas de varias páginas: 60 productos generan 4 páginas, todas con la marca y con contenido, sin páginas en blanco; la tabla se pagina repitiendo cabecera y los totales pasan a la página siguiente si no caben. Los datos de empresa son ficticios (`ElectroMartínez Demo S.L.`, `DEMO-FICTICIO-0000`, dirección ficticia, `info@example.com`, `www.example.com`, 644 956 908) y la etiqueta de devolución usa la misma dirección ficticia y añade «Documento de demostración sin validez». Numeración e importes sin cambios.
- Teléfono y WhatsApp: 616 180 340 pasa a 644 956 908 en toda la web (enlaces `tel:+34644956908` y `https://wa.me/34644956908`, corregido el 34 que faltaba en WhatsApp); los demás teléfonos inventados pasan al mismo número. Correos visibles de `@electromartinez.com` pasan a `@example.com` (también `server/make-admin.js`), sin cambiar la configuración de envío de correo.
- Datos inventados: el IBAN de transferencia de la confirmación de pedido se marca como ficticio y no válido, con aviso de que no se debe transferir; las direcciones «Calle Principal 123, Ciudad, País» pasan a «Calle Ficticia 000, 00000 Ciudad de Ejemplo (demo)».
- Envíos: `ShippingPolicy.jsx`, `AboutUs.jsx` y la descripción de `Home.jsx` dejan de hablar de importes en dólares o del umbral de 50; el envío es gratuito en todos los pedidos, como aplica el pago (0 €), y se quitan cargos de reenvío y costes adicionales que lo contradecían. No se toca el cálculo del pago ni los precios.
- Prueba nueva `server/__tests__/invoice-pdf.test.js` (3/3): la factura normal lleva la marca y los datos ficticios (sin `B12345678` ni `electromartinez.com`), la de 60 productos reparte la marca en todas sus páginas sin dejar páginas en blanco, y las filas y los totales usan la misma fuente en todas las páginas.
- Comprobado: `(cd client && nice -n 19 npm run build)` en verde y `(cd server && nice -n 19 npm test)` con 8 suites y 34 pruebas en verde. Probado a mano queda apuntado en `docs/planificacion/TAREAS.md` (T-22 a T-24).

## 2026-12-25 (panel: menú lateral en móvil)

- En móvil (< `md`) `AdminSidebar` es una barra compacta a todo el ancho (80 px de alto) con un botón «Menú» accesible (`aria-expanded`, `aria-controls`, nombre accesible «Menú») que despliega las 9 secciones; se cierra al navegar y al cambiar de ruta. Medido con `agent-browser` a 390 y 320 px: barra de 390/320 × 80 px; abierta, 649 px de alto con los 9 enlaces dentro del ancho; todos navegan y dejan `aria-expanded=false`. En `md` o más sigue la barra lateral de 256 px con cabecera, enlaces y «Volver a la tienda», con el botón oculto.
- Productos, formulario de producto, categorías, marcas y pedidos, que ya usaban `flex-col md:flex-row`, quedan con el menú compacto antes del contenido. El título de cada pantalla se ve sin bajar a 390×844 y 320×568 (en 320×568 los títulos quedan entre 304 y 384 px desde arriba) y `scrollWidth` = ancho de pantalla en 390, 320 y 1280 (390/320/1280). En 1280 la barra lateral mide 256 px.
- Las pantallas que usaban `AdminSidebar` en una fila sin `flex-col` (Dashboard, Análisis de Ventas, detalle de pedido, Cupones y Devoluciones) pasan su contenedor a `flex-col md:flex-row` para que el menú móvil no las empeore; no se toca su contenido. Tras el ajuste: a 390 todas caben (`scrollWidth` 390) y a 320 quedan desbordes propios pequeños en Dashboard (341), Cupones (332) y Análisis de Ventas (326); antes del arreglo daban 565, 1409 y 791 a 390 y 320. Detalle de pedido y Devoluciones caben a 320; en 1280 siguen igual.
- Comprobado: `(cd client && nice -n 19 npm run build)` en verde. No hay tests en `client/` ni se ha tocado `server/`.

## 2026-12-25 (panel: formularios en móvil)

- Fix vista #4: el formulario de producto (nuevo y editar) apila la barra lateral en móvil (`flex-col md:flex-row`), usa `min-w-0` en el contenido principal y padding adaptable (`p-4 sm:p-6 md:p-8`) en la página y el formulario; las tarjetas y el editor de texto parten o ajustan sus barras, las fechas/horas de descuento se apilan y los botones de guardar/cancelar también. Las pestañas se desplazan solo dentro de su fila (`overflow-x-auto`), no arrastran la página y la pestaña activa queda visible al pulsarla. Comprobado con `agent-browser` y datos simulados a 390 y 320 px en las 6 pestañas, en nuevo y editar, y con descuento activo: `scrollWidth` de la página = 390/320, sin campos, botones ni miniaturas fuera de pantalla; la fila de pestañas mide 1317 px dentro de 326/256 px. En escritorio se mantienen los mismos tamaños y disposición (`sm:`/`md:`).
- Fix vista #4: categorías y marcas tenían el mismo fallo de barra lateral y contenido; se aplica el mismo arreglo de disposición, cabeceras, filtros y modales (paddings adaptables, modal a una columna y botones apilados en móvil). Comprobado a 390 y 320 px: página `scrollWidth` = 390/320 y modal de 358/288 px sin desbordes.
- Ya pasaba antes de #21: medido con el mismo servidor simulado en el commit anterior (`66f4297`), a 390 y 320 px el formulario de producto daba `scrollWidth` 1567, categorías 1254 y marcas 1208; la disposición y las pestañas no cambiaron en #21 (solo se sustituyó el campo de imágenes por `PhotoDropzone`).
- Comprobado: `(cd client && nice -n 19 npm run build)` en verde. No hay tests en `client/` y no se ha tocado `server/`.

## 2026-12-25 (vista: buscador y acciones del panel)

- Fix vista #9: en escritorio la lista de sugerencias del buscador puede ser más ancha que el campo, hasta `26rem` o el ancho del campo si es mayor, sin salirse de la pantalla (`calc(100vw - 4rem)` de tope; medido a 1280 px con sesión de administrador: campo 274 px, lista 416 px y borde derecho en 746 < 1280; a 768 px: borde derecho en 746 < 768). Los nombres usan `line-clamp-2` y se leen en dos líneas (40 px) en escritorio y móvil. En 390 y 320 px la lista mantiene el ancho del campo.
- Fix vista #9: «Ver todos los resultados» queda fijo al pie de la lista, fuera del área desplazable de resultados, que limita su alto con `min(21rem, calc(100dvh - 12rem))`. Comprobado con `agent-browser` y un servidor simulado a 1280×800, 390×844, 320×568, 390×400 y 320×280: con 6 resultados el pie siempre queda dentro de la pantalla (por ejemplo, en 390×400 acaba en 378 < 400 y la lista interior sí se desplaza). Sin resaltado inicial; flechas recorren los 6 productos y luego «Ver todos», y Enter sin selección sigue yendo a `/shop?q=lavadora`.
- Fix vista #10: en la tabla del panel a 390 y 320 px la columna fija «Acciones» pasa de 180 px a 60 px: cabecera con icono y «Acciones» accesible solo para lector de pantalla, botones de producto apilados y «Ver detalle» solo con icono en pedidos; el botón de ordenar ocupa solo su texto en móvil. Comprobado a 390 y 320 px: la cabecera «Nombre» se ve y se pulsa para ordenar, el botón de acción mide 44×44 y responde, y en pedidos «Pedido» ordena y la acción abre el detalle. En `sm` y escritorio se mantiene el aspecto anterior. La tabla de pedidos, que usa el mismo componente, queda igual de estrecha.
- Comprobado: `(cd client && nice -n 19 npm run build)` en verde. No hay tests en `client/` y no se ha tocado `server/`.

## 2026-12-25 (panel: fotos arrastrando)

- Parte de #10: los formularios de producto, categoría y marca del panel usan el componente común `client/src/components/admin/PhotoDropzone.jsx` con `react-dropzone` (v20, instalada con `legacy-peer-deps`): se pueden soltar imágenes en la zona o elegir con el botón, ver la miniatura y quitarla antes de guardar. Producto admite hasta 5 imágenes por guardado; categoría y marca una sola.
- Validación en cliente y servidor con los mismos límites: JPG, PNG, GIF o WEBP, máximo 5 MB por imagen (5 imágenes por guardado en producto, 1 en categoría y marca). Un fichero que no vale o se pasa del máximo se rechaza con un mensaje claro en la zona. Se evita duplicar la misma imagen, soltar fuera de la zona no abre el fichero y las miniaturas liberan su URL al quitarse o cerrar. Editar mantiene las imágenes existentes y guardar sin tocarlas no las borra; en categoría y marca se puede quitar la imagen actual y se borra al guardar.
- En el servidor `upload` devuelve 400 con mensajes en español para tipo, tamaño y número (las rutas mantienen `auth` y `adminAuth`) y los errores de esas rutas ya no enseñan mensajes internos. Prueba nueva `server/__tests__/upload-validation.test.js` (9/9), que también comprueba que editar sin cambiar la foto la conserva y que quitarla la elimina.
- Guardar dos veces no duplica: los formularios bloquean el botón y el envío mientras guardan; si falla el guardado se mantiene la selección.
- Comprobado: `(cd client && nice -n 19 npm run build)` en verde y `(cd server && nice -n 19 npm test)` con 7 suites y 31 pruebas en verde (incluida `upload-validation.test.js`, 9/9). Pruebas a mano apuntadas en `docs/planificacion/TAREAS.md` (T-19 a T-21).

## 2026-12-25 (buscador: sugerencias mientras escribes)

- Feature #9: al escribir en el buscador de la cabecera salen debajo hasta 6 productos con foto y precio y la opción «Ver todos los resultados», que lleva a `/shop?q=...`. La lista se maneja con teclado (`cmdk`: flechas y Enter), ratón y dedo; Escape, tocar fuera y cambiar de página la cierran. Al aparecer la lista o cambiar la búsqueda no hay nada resaltado; las flechas o el ratón resaltan un producto y Enter lo elige, y Enter sin nada resaltado hace la búsqueda como antes. El campo vacío o con solo espacios no busca y se mantienen las búsquedas recientes.
- Se quitan los accesos directos a categorías y marcas que enseñaba la lista anterior: solo salen productos, como pide la issue. El campo mantiene «Buscar productos, marcas o categorías...» y la búsqueda sigue encontrando productos por marca y categoría (cubierto por las pruebas).
- Las peticiones esperan 300 ms desde la última tecla, se cancelan al cambiar la búsqueda y nunca se enseñan resultados de una consulta anterior que llegue tarde. Mientras carga se indica, y «No hay resultados» y «Ha fallado la búsqueda» son mensajes distintos y sin datos internos.
- El precio sale del servidor igual que en la tienda (con descuento si lo hay) y los productos sin foto muestran un icono. La lista limita su altura para el teclado del móvil y se adapta a 320 px y a pantalla girada.
- `GET /api/product/search` acepta `limit` solo si llega (entre 1 y 100; sin `limit` devuelve todos los resultados como antes), filtra con `isActive: { $ne: false }` para no enseñar productos inactivos (también vale para datos antiguos sin el campo) y rechaza límites no válidos. Se elimina `/api/product/search-suggestions`, que construía la expresión regular sin escapar. La búsqueda sigue escapando símbolos, limitando el término a 100 caracteres y devolviendo errores genéricos. Pruebas nuevas en `server/__tests__/product-search.test.js` para símbolos de expresión regular, límite, productos inactivos y precio con descuento.
- Añadida la dependencia `cmdk` en `client/` para la lista accesible con teclado.
- Comprobado: `(cd client && nice -n 19 npm run build)` en verde y `(cd server && nice -n 19 npm test)` con 6 suites y 22 pruebas en verde (incluida `product-search.test.js`, 10/10). La lista se comprobó en Chromium con `agent-browser` contra un servidor de búsqueda simulado: sin nada resaltado al aparecer, Enter lleva a `/shop?q=lavadora`; ArrowDown resalta el primero y el segundo, Enter abre el segundo producto; al cambiar la búsqueda vuelve a no haber nada resaltado; el ratón resalta el tercero y Escape cierra la lista. No hay tests en `client/`; las pruebas a mano quedan apuntadas en `docs/planificacion/TAREAS.md` (T-18).
## 2026-12-25 (panel: tablas de productos y pedidos)

- Parte de #10: productos y pedidos usan la misma tabla reutilizable (`client/src/components/admin/AdminTable.jsx`) con `@tanstack/react-table` (v8, instalada con `legacy-peer-deps`): orden al pulsar una columna (fechas e importes por valor numérico, no como texto), un buscador común y paginación de 10/25/50 filas. Se mantienen los filtros de cada pantalla, los contadores, los enlaces y acciones de cada fila y el aspecto actual.
- Productos carga todos los registros mediante `GET /api/admin/products` (protegida con `auth` y `adminAuth`), en vez de quedarse con los 12 primeros que devolvía la ruta pública; pedidos mantiene `GET /api/order`. No se han tocado pagos, precios, cambios de estado ni permisos.
- Estados cubiertos: carga, error con «Reintentar» sin mostrar datos internos, sin datos, búsqueda o filtros sin resultados, página recolocada al buscar/filtrar/cambiar el tamaño o borrar en la última página, y respuestas tardías ignoradas. Los datos antiguos con campos vacíos o categoría/usuario borrados no rompen la fila. En móvil las columnas se desplazan, las acciones quedan fijas a la derecha con objetivos táctiles de 44 px y el panel se apila a 320 px o girado.
- Prueba nueva `server/__tests__/admin-products.test.js` (3/3): sin sesión responde 401, un usuario normal 403 y un administrador recibe todos los productos, también los inactivos y los que tienen la categoría borrada.
- Comprobado: `(cd client && nice -n 19 npm run build)` en verde y `(cd server && nice -n 19 npm test)` en verde. Pruebas a mano apuntadas en `docs/planificacion/TAREAS.md` (T-14 a T-17).

## 2026-12-25 (confirmaciones con el aspecto de la tienda)

- Fix #11: los cuatro avisos `window.confirm` (vaciar carrito, eliminar todos los favoritos, eliminar una reseña y recalcular descuentos) pasan a una ventana propia hecha con el `<dialog>` del navegador (`client/src/components/ConfirmDialog.jsx`), sin librería nueva. No queda ningún `window.confirm` en `client/`.
- Cada ventana explica qué va a pasar y tiene «Cancelar» y un botón con el nombre de la acción. Al abrirse el foco va a «Cancelar», no al botón que actúa; se cierra con Escape y con «Cancelar» sin hacer nada, y se puede volver a abrir. Pulsar dos veces el botón de confirmar no lanza la acción dos veces, y si falla se muestra el error como antes (toast en cada pantalla). En móvil de 320 px y girado los botones se apilan y el contenido se desplaza si hace falta.
- Comprobado: `(cd client && nice -n 19 npm run build)` en verde y `grep` sin `window.confirm` en `client/src`; no hay tests en `client/`. Prueba a mano apuntada en `docs/planificacion/TAREAS.md` (T-12 y T-13).

## 2026-12-25 (móvil: filtros, tarjetas y ficha)

- Fix #4: en `/shop` móvil los filtros empiezan cerrados detrás de un botón «Filtros» que dice cuántos hay puestos. El panel se abre y cierra con teclado (`aria-expanded`, foco al abrir y al cerrar y Escape) y se cierra al pasar a escritorio; en `lg` el lateral queda como estaba. Al entrar con filtros en la URL se aplican y cuentan, y sin resultados con filtros puestos se explica y aparece «Quitar filtros». El buscador y la URL de #3 no cambian.
- Fix #5: las tarjetas de producto muestran la foto entera (`object-contain`) sobre fondo blanco con la misma altura de imagen para todas; etiquetas, corazón y alturas de fila se mantienen, y las fotos de categoría de la portada también dejan de recortarse.
- Fix #6: la fila de marca, fabricante, modelo y SKU de la ficha pasa a varias líneas en móvil, admite palabras largas sin espacios, se muestra aunque solo quede el SKU y queda igual en escritorio. Las migas de pan y el nombre del producto se parten en varias líneas (también con categorías o palabras largas), y las filas de precio, cantidad, especificaciones y detalles no ensanchan la ficha.
- Comprobado: `(cd client && nice -n 19 npm run build)` en verde; revisión del diff (no hay tests en `client/`). Probado a mano queda apuntado en `docs/planificacion/TAREAS.md` (T-09 a T-11).

## 2026-12-25 (pruebas del servidor en el CI)

- Las pruebas de `server/` arrancan solas con `npm test` (E-01): MongoDB en memoria y claves inventadas, fijadas en `server/pruebas/`. Aunque exista `config/index.env`, no pueden tocar la base de datos, los pagos ni el correo de verdad.
- Corregidas cuatro pruebas antiguas que esperaban respuestas que el servidor ya no da: los errores van en `errors` y la búsqueda usa `search` y devuelve una lista. El servidor no cambia.
- El CI pasa también las pruebas del servidor en cada PR.

## 2026-12-25 (buscador: filtrado real y búsqueda en la URL)

- Fix #3: buscar desde la cabecera lleva a `/shop?q=...` y la tienda muestra solo los productos que coinciden, con el texto buscado visible y un botón para quitarlo. La URL es la fuente de verdad: funciona al recargar, compartir y con atrás/adelante, y buscar otra cosa estando en la tienda cambia los resultados.
- Filtros y orden se aplican sobre los resultados de búsqueda; una respuesta lenta anterior no pisa a otra más nueva. Si la búsqueda devuelve productos pero los filtros activos los ocultan, se dice y se ofrece «Quitar filtros», que deja la búsqueda y limpia los filtros de la URL y del panel lateral. Sin resultados se indica, y si falla la petición se muestra un error con reintento en vez del catálogo entero. La búsqueda vacía o de solo espacios muestra la tienda completa sin etiqueta. Mensajes, contador y etiqueta se ajustan en móvil de 320 px con textos largos.
- `GET /api/product/search` valida el parámetro `search` (tipo y máximo 100 caracteres), escapa símbolos de expresión regular y busca por nombre, marca y nombre de categoría sin distinguir tildes ni mayúsculas en los dos sentidos. Los errores devuelven un mensaje genérico sin datos internos.
- Prueba nueva `server/__tests__/product-search.test.js`: antes del arreglo fallaban sus 6 casos; después pasan 6/6 con `NODE_ENV=test npx jest __tests__/product-search.test.js --runInBand --forceExit` desde `server/` usando `mongodb-memory-server` y datos de prueba, sin leer `.env` ni usar claves reales. El resto de la batería del servidor sigue pendiente de E-01 y el CI no ejecuta tests del servidor.
- Comprobado: `node --check` de los ficheros del servidor tocados y `(cd client && nice -n 19 npm run build)` en verde. Probado a mano queda apuntado en `docs/planificacion/TAREAS.md`.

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
