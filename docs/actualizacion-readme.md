# Actualización automática del README de perfil

Este documento describe cómo se generan y publican las secciones dinámicas de vídeos y artículos del README. No forma parte de la portada del perfil.

## Comandos

| Comando | Qué hace | Modifica |
| --- | --- | --- |
| `npm test` | Pruebas offline con datos de prueba (sin red). | Nada |
| `npm run test:feeds` | Diagnóstico de conectividad: consulta los feeds en vivo. Falla si alguna fuente no devuelve datos válidos. No usa la caché. | Nada |
| `npm run preview` | Genera `README-preview.md` con el resultado que se publicaría. | Solo `README-preview.md` |
| `npm start` | Publica: actualiza `README.md` y las cachés cuando hay datos nuevos. | `README.md`, `src/last-known-*.json` |
| `./local-update.sh` | Genera la previsualización y muestra las diferencias con `README.md`. | Solo `README-preview.md` |

## Secciones delimitadas

Cada sección dinámica está entre dos marcadores HTML ocultos en GitHub:

- `<!-- youtube-section:start -->` ... `<!-- youtube-section:end -->`
- `<!-- blog-section:start -->` ... `<!-- blog-section:end -->`

El resto del README se edita directamente en `README.md`: el generador lo conserva tal cual. Si faltan marcadores, están repetidos o en orden incorrecto, la generación falla con código distinto de cero antes de consultar los feeds o escribir archivos.

## Política de degradación

Cada fuente (vídeos y artículos) se resuelve por separado, en este orden:

1. **Feed en vivo válido:** se usa su contenido y se actualiza su caché (`src/last-known-videos.json` o `src/last-known-posts.json`). Un feed malformado, vacío o sin elementos con título, enlace HTTP(S) y fecha válida cuenta como fallo.
2. **Caché válida:** si el feed falla, se usa la última caché correcta. La caché no se sobrescribe con datos vacíos.
3. **Sin datos utilizables:** se conserva íntegra la sección publicada en `README.md`.

Un fallo de una fuente no impide actualizar la otra. Al ejecutar `npm start` se registra el origen usado por cada sección (`live`, `cache` o `published`).

## Automatización

El workflow `.github/workflows/update-readme.yml` se ejecuta una vez al día a las 10:30 en `Europe/Madrid` y también puede lanzarse manualmente. Usa Node 24, no lanza dos ejecuciones a la vez y solo crea un commit si cambian `README.md` o alguna caché.

## Pruebas

Las pruebas de `test/` usan fixtures y stubs: no realizan peticiones de red ni escriben en las cachés reales. El diagnóstico remoto es `npm run test:feeds` y debe ejecutarse de forma explícita.
