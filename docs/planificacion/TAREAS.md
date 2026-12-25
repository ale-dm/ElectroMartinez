# Tareas

Lo que hay que **hacer o probar a mano**. No son cambios de código: esos van en issues.

| ID | Dónde | Qué hacer | Qué tiene que pasar |
|---|---|---|---|
| T-01 | Ficha de producto y tarjeta en `/shop` | Añadir un producto con existencias desde cada sitio; abrir el panel lateral y `/carrito`; pulsar + hasta el máximo | El carrito enseña las existencias reales, el + llega hasta ellas y se desactiva al llegar; añadirlo dos veces suma sin pasarse |
| T-02 | Carrito con datos guardados | Con un carrito antiguo en `localStorage` (array sin versión) y con JSON roto, recargar la tienda | No da error: el antiguo se descarta y el roto deja el carrito vacío |
| T-03 | Navegación | Bajar en `/shop`, abrir una ficha y volver atrás con el navegador; en `/shop` cambiar filtros | Al abrir la ficha se ve arriba del todo; al volver atrás se mantiene la posición anterior; cambiar filtros no da saltos |
| T-04 | Barra en móvil (390 px y 320 px, vertical y girada) | Abrir el menú y pulsar Inicio (ya en portada), Productos y Favoritos; pulsar el carrito y luego «Ver Carrito Completo»; volver atrás con el navegador | El menú se cierra en todos los casos y el carrito se ve sin el menú detrás |
| T-05 | Barra en móvil y escritorio, sin sesión, con usuario y con administrador | Mirar «Login», «Register» y «Mi Cuenta» y compararlos con «Inicio» y «Productos»; pasar el ratón por encima en escritorio | Los tres se leen igual de bien que Inicio y Productos y cambian al color primario al pasar el ratón |
