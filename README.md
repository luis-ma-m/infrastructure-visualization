# Road Intelligence Platform

Plataforma internacional de inteligencia geoespacial para agregar, normalizar y analizar información sobre infraestructuras viarias.

> El MVP explora incidencias y observaciones disponibles; no certifica el estado físico del pavimento ni sustituye inspecciones técnicas.

## Principios

- Modelo de datos y arquitectura agnósticos de proveedor y geografía.
- Open data first, con trazabilidad y cumplimiento de licencias.
- Conservación del payload original y de los históricos permitidos.
- Separación entre incidencias, observaciones y defectos físicos.
- Cobertura explícita: ausencia de datos no significa ausencia de problemas.
- Arquitectura modular sin microservicios prematuros.

## Alcance inicial

1. Registro y estado de fuentes.
2. Ingesta desacoplada de la interfaz.
3. Almacenamiento raw y normalización canónica.
4. Explorador geográfico global.
5. Analítica básica con métricas conscientes de cobertura.

## Stack

- Next.js + TypeScript
- PostgreSQL + PostGIS
- MapLibre GL JS
- Python opcional para parsers geoespaciales complejos
- Docker y scheduler sencillo

## Documentación

- [RCD — Requisitos de datos y diseño de componentes](docs/RCD.md)
- [PRD — Product Requirements Document](docs/PRD.md)
- [Guía de desarrollo local](docs/DEVELOPMENT.md)

## Estado

Foundation en construcción. Las integraciones externas deben habilitarse solo después de comprobar licencias, disponibilidad, límites y credenciales. No se incluyen datos sintéticos como si fueran datos reales.

Consulta [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) para requisitos, variables de entorno, arranque de PostGIS, migración inicial y endpoints disponibles.
