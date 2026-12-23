---
name: release
description: Prepara una release de ElectroMartinez (versión, PR developer → main, tag y Release de GitHub). Cárgala solo cuando pidan subir a main, sacar una versión o hacer un tag. No la cargues para mergear PR normales a developer (git-pr).
---

Pedir la release autoriza los pasos de abajo y nada más. Puede publicar la web en Vercel. Donde pone **PARA**, avisa y espera.

## Antes

- `git fetch origin --tags`. **PARA** si no hay nada nuevo en `git log origin/main..origin/developer --oneline`, si el CI de `developer` no está en verde o si hay PR abiertas a `developer`.
- Si `git merge-base --is-ancestor origin/main origin/developer` falla, trae `main` a `developer` con una PR y merge commit.

## Pasos

1. **Versión**: desde el último tag (`git describe --tags --abbrev=0 origin/main`; si no hay ninguno, `v0.1.0`), según los títulos de los commits: `feat` sube MENOR y el resto, PARCHE. Si es MAYOR (rompe datos, configuración o algo que se usa), **PARA** y pregunta.
2. Rama `chore/release-vX.Y.Z` desde `developer`: sube la versión en `client/package.json` y `server/package.json`, PR a `developer`, CI en verde y squash.
3. PR `developer → main` titulada `release: <resumen>`, con qué sale, la versión y qué hay que hacer a mano (datos, variables nuevas).
4. Con el check `test` en verde y sin conflictos: `gh pr merge <n> --merge`. Nunca squash, `--admin` ni `--delete-branch`.
5. `gh release create vX.Y.Z --target main --generate-notes`.
6. Trae `main` a `developer` (PR con merge commit) y di la versión, los enlaces y qué falta por hacer a mano.
