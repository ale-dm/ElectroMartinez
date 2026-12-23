---
name: idea
description: Convierte una frase en una issue de ElectroMartinez bien escrita, con etiquetas y sin duplicados. Solo para Claude. Cárgala cuando el usuario escriba /idea, pida apuntar una idea para más adelante o haga falta crear la issue de una tarea. No la cargues para fallos (fallo).
argument-hint: '<la idea en una frase>'
---

Escribir `/idea` autoriza a crear la issue; no a programarla.

1. **¿Existe?** `gh issue list --state all --search "<palabras>"`. Si hay una parecida o ya está hecha, enséñala y pregunta si se amplía.
2. **Escríbela** con las secciones de `.github/ISSUE_TEMPLATE/idea.md`: corta y con criterios comprobables. Las dudas van a «Decisiones abiertas», con tu propuesta. No inventes detalles técnicos. El repositorio es público: nada personal.
3. **Etiquetas**: `enhancement`, un `esfuerzo-*` y una `P*` (`P3` si no se sabe).
4. **Responde** con el enlace y las decisiones abiertas. Para hacerla: `/tarea <n>`.
