---
name: docs-proyecto
description: Qué documento de ElectroMartinez hay que actualizar y cómo. Cárgala al cerrar cualquier cambio o cuando la tarea sea escribir o reorganizar documentación, planificación, decisiones o el changelog.
---

Todo en español, directo y con fecha absoluta (`AAAA-MM-DD`).

| Si el cambio… | Actualiza |
|---|---|
| Sea cual sea | `docs/CHANGELOG.md`: entrada nueva arriba, `## AAAA-MM-DD (tema)`, con viñetas y el resultado real de las comprobaciones. |
| Hay que probarlo a mano | `docs/planificacion/TAREAS.md`: una fila `T-NN` con los pasos y el resultado esperado. |
| Cambia el estado, las prioridades o una decisión abierta | `docs/SIGUIENTES_PASOS.md`. Lo hecho se borra de ahí. |
| Descubre o resuelve un problema | `docs/planificacion/ERRORES.md` (fallos) o `DEUDA_TECNICA.md` (funciona, pero está mal resuelto). |
| Cambia cómo se instala, se configura o se usa | `README.md`, y `.env.example` si hay una variable nueva (nunca `.env`). |
| Cambia agentes, skills o el flujo de trabajo | `AGENTS.md` y, si aplica, `CONTRIBUTING.md`. |

1. **No inventes estado**: cifras, tests, issues y fechas se comprueban en el repositorio o en la salida real de un comando.
2. **No dupliques**: enlaza. Las reglas viven solo en `AGENTS.md`.
3. Las ideas van a issues, no a un documento nuevo.
