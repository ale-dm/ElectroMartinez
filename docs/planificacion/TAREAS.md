# Tareas

Lo que hay que **hacer o probar a mano**. No son cambios de código: esos van en issues.

| ID | Dónde | Qué hacer | Qué tiene que pasar |
|---|---|---|---|
| T-01 | Ficha de producto y tarjeta en `/shop` | Añadir un producto con existencias desde cada sitio; abrir el panel lateral y `/carrito`; pulsar + hasta el máximo | El carrito enseña las existencias reales, el + llega hasta ellas y se desactiva al llegar; añadirlo dos veces suma sin pasarse |
| T-02 | Carrito con datos guardados | Con un carrito antiguo en `localStorage` (array sin versión) y con JSON roto, recargar la tienda | No da error: el antiguo se descarta y el roto deja el carrito vacío |
| T-03 | Navegación | Bajar en `/shop`, abrir una ficha y volver atrás con el navegador; en `/shop` cambiar filtros | Al abrir la ficha se ve arriba del todo; al volver atrás se mantiene la posición anterior; cambiar filtros no da saltos |
| T-04 | Barra en móvil (390 px y 320 px, vertical y girada) | Abrir el menú y pulsar Inicio (ya en portada), Productos y Favoritos; pulsar el carrito y luego «Ver Carrito Completo»; volver atrás con el navegador | El menú se cierra en todos los casos y el carrito se ve sin el menú detrás |
| T-05 | Barra en móvil y escritorio, sin sesión, con usuario y con administrador | Mirar «Login», «Register» y «Mi Cuenta» y compararlos con «Inicio» y «Productos»; pasar el ratón por encima en escritorio | Los tres se leen igual de bien que Inicio y Productos y cambian al color primario al pasar el ratón |
| T-06 | Buscador de la cabecera y `/shop` | Buscar «lavadora»; recargar `/shop?q=lavadora` y usar atrás/adelante; buscar otra cosa estando ya en la tienda | Solo salen lavadoras, con el texto buscado visible y forma de quitarlo; la URL manda al recargar y en el historial; los resultados cambian con la nueva búsqueda |
| T-07 | `/shop?q=...` en móvil (320 y 390 px) y sin conexión | Buscar algo sin resultados y con símbolos como `(`; cortar la red y recargar `/shop?q=lavadora`; probar con el texto de búsqueda largo | Sin resultados lo dice y no sale el catálogo entero; con error o sin conexión sale un mensaje, no «sin resultados»; el buscador y la etiqueta caben sin desbordar |
| T-08 | `/shop` con búsqueda y filtros | Buscar «lavadora», activar un filtro de marca incompatible y pulsar «Quitar filtros»; probar con una búsqueda muy larga en 320 px | Dice que los filtros ocultan resultados y no que no hay búsqueda; al quitar vuelven los resultados y desaparecen los filtros de URL y panel (incluido precio); mensajes y contador no desbordan |
