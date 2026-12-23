---
name: tarea
description: Lleva una tarea de ElectroMartinez de principio a fin como orquestador (encargo al programador, revisión, merge y resumen). Solo para Claude. Cárgala cuando el usuario escriba /tarea, dé un número de issue para hacer, pida un cambio, pida revisar una PR o pregunte qué toca ahora. No la cargues si eres el programador ni para preguntas que no cambian nada.
argument-hint: '[nº de issue o descripción; vacío = qué toca ahora]'
---

Aplica «Si eres Claude» de `AGENTS.md`. Pedir la tarea autoriza la issue, la rama, la PR a `developer` y su merge con el CI en verde. No autoriza subir a `main` ni desplegar.

## 0. Sin número ni descripción

Mira `docs/SIGUIENTES_PASOS.md` y las issues y PR abiertas. Propón hasta tres tareas con tu recomendación y espera a que elija.

## 1. Entender

- Con número: `gh issue view <n> --comments`. Si está cerrada o ya tiene PR, dilo y para. Sin número: crea la issue con la skill `idea`.
- Pregunta, en un solo mensaje, solo lo que cambie el resultado. Si no cabe en una PR, propón las partes.

## 2. Encargar

Plantilla (quita lo que no aplique):

```
Objetivo: <qué debe pasar, visto por quien lo usa>. Issue #<n>.
Contexto: <decisiones tomadas y dónde empezar>
Skills: git-pr<, las técnicas que toquen>
Hecho cuando:
- <criterio comprobable>
- Pasa lo que dice «Comprobar» en AGENTS.md, con un test del caso que podría romperlo si hay tests
- El cambio está en docs/CHANGELOG.md y, si hay que probarlo a mano, en docs/planificacion/TAREAS.md
No toques: <límites>
Entrega: rama desde origin/developer y PR a developer con «Closes #<n>». Espera al CI. No mergees.
```

## 3. Revisar

Compara el diff con «Hecho cuando» y mira:

- Precios y permisos comprobados en el servidor.
- Avisos de pago repetidos sin doble pedido ni doble cobro.
- Entrada validada y errores sin datos internos.

Una ronda de correcciones, al mismo hilo. **Pregunta antes de mergear** si borra o cambia datos reales, exige una variable de entorno nueva o se sale de lo pedido.

## 4. Mergear

Con el check `test` en verde (GitHub no lo exige: compruébalo tú): squash, cierra la issue, borra la rama y deja la carpeta en `developer` al día.

## 5. Resumen al usuario

Breve: qué cambia, PR, qué mirar a mano, qué queda sin comprobar y la siguiente tarea recomendada, en un hilo nuevo.
