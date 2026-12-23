---
name: probar
description: Guía las pruebas manuales pendientes de ElectroMartinez, de cinco en cinco, y apunta el resultado. Solo para Claude. Cárgala cuando el usuario escriba /probar, pregunte qué queda por probar o cuente el resultado de una prueba manual. No la cargues para tests automáticos.
argument-hint: '[tema o T-NN; vacío = lo más importante]'
---

El usuario prueba en el navegador; tú le das los pasos y apuntas. No des por probado algo que no haya confirmado.

1. **Elegir**: las filas pendientes de `docs/planificacion/TAREAS.md`; con tema o `T-NN`, esa. Si una prueba pide algo que ya no existe, compruébalo y propón quitarla. Si no hay ninguna, dilo.
2. **Dar una tanda** de hasta cinco, numeradas, en dos líneas: qué hacer y qué tiene que pasar. Termina con: «Contesta, por ejemplo: 1 bien, 2 falla y qué has visto, 3 paso».
3. **Con cada respuesta**: si va bien, se marca. Si falla, pide solo el dato que falte y prepara la issue con la skill `fallo`. Si pasa, sigue pendiente.
4. **Cerrar**: una sola PR por sesión, rama `docs/pruebas-AAAA-MM-DD`, con las filas actualizadas y el número de issue junto a lo que falla.
