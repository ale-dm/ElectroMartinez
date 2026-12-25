# Tareas

Lo que hay que **hacer o probar a mano**. No son cambios de código: esos van en issues.

| ID | Dónde | Qué hacer | Qué tiene que pasar |
|---|---|---|---|
| T-01 | Ficha de producto y tarjeta en `/shop` | Añadir un producto con existencias desde cada sitio; abrir el panel lateral y `/carrito`; pulsar + hasta el máximo | El carrito enseña las existencias reales, el + llega hasta ellas y se desactiva al llegar; añadirlo dos veces suma sin pasarse |
| T-02 | Carrito con datos guardados | Con un carrito antiguo en `localStorage` (array sin versión) y con JSON roto, recargar la tienda | No da error: el antiguo se descarta y el roto deja el carrito vacío |
| T-03 | Navegación | Bajar en `/shop`, abrir una ficha y volver atrás con el navegador; en `/shop` cambiar filtros | Al abrir la ficha se ve arriba del todo; al volver atrás se mantiene la posición anterior; cambiar filtros no da saltos |
