# PRD — Road Intelligence Platform

**Versión:** 0.1.0 · **Fecha:** 1 de diciembre de 2026 · **Estado:** Draft — Ready for development

## 1. Visión

Road Intelligence Platform es una plataforma de inteligencia geoespacial especializada en infraestructuras viarias. Agrega fuentes heterogéneas y las convierte en información trazable para entender dónde existen incidencias, cómo evolucionan y dónde conviene inspeccionar.

**Propuesta de valor:** convertir datos dispersos sobre carreteras en inteligencia accionable.

No compite inicialmente con Waze o Google Maps y no certifica el estado físico de carreteras.

## 2. Objetivos

- Agregar múltiples proveedores y países.
- Construir una base geográfica internacional.
- Normalizar y comparar territorios.
- Identificar concentraciones y recurrencia.
- Facilitar la identificación de tramos a inspeccionar.
- Preparar predicción y priorización futura.

Fuera del MVP: certificar pavimento, sustituir inspecciones, predecir accidentes, navegación, puntuación definitiva del pavimento o inventar históricos no publicados.

## 3. Usuarios

1. **Administraciones públicas:** detectar recurrencia, planificar inspecciones, analizar seguridad y justificar actuaciones.
2. **Empresas de conservación:** oportunidades de intervención, planificación y necesidades territoriales.
3. **Movilidad y logística:** condiciones de circulación, exposición a riesgos e integración en sistemas.
4. **Aseguradoras:** exposición territorial y análisis de factores de riesgo.

## 4. Alcance MVP

### M1 — Data Sources
Listado de fuentes, proveedor, cobertura, categorías, última actualización, estado, activación y errores. Tipos: Open data, Free API, Commercial API, Restricted access y Experimental.

### M2 — Data Ingestion
Ingesta desacoplada de UI: descarga, normalización, raw storage, deduplicación, actualización de eventos, errores e importaciones manuales.

### M3 — Global Road Map
Mapa global, geometría viaria, incidencias, filtros geográficos/temporales/categoría/proveedor, capas, clusters y heatmap. El detalle de evento muestra categoría, descripción, fuente, fechas, localización, carretera, severidad original, estado y enlace al origen.

No mezclar visualmente accidentes, obras y defectos físicos.

### M4 — Analytics Dashboard
Total Events, Active Events, Events by Category/Source, Events per km, Recurring Locations, Historical Trend y Source Coverage. Filtros por país, región, periodo, categoría y fuente. No calcular eventos/km si la geometría y cobertura no lo permiten.

### M5 — Road Network
Carreteras, tramos, tipología, relación evento-segmento e histórico por tramo. Red inicial basada en OpenStreetMap.

## 5. Requisitos funcionales

| ID | Requisito | Prioridad |
|---|---|---|
| FR-001 | Registrar fuentes | P0 |
| FR-002 | Ejecutar conectores independientes | P0 |
| FR-003 | Almacenar datos originales | P0 |
| FR-004 | Normalizar incidencias | P0 |
| FR-005 | Mapa global | P0 |
| FR-006 | Filtrar categoría | P0 |
| FR-007 | Filtrar fuente | P0 |
| FR-008 | Detalle de incidencia | P0 |
| FR-009 | Geometría viaria | P0 |
| FR-010 | Relacionar incidencias y carreteras | P0 |
| FR-011 | Heatmap | P0 |
| FR-012 | Tendencias temporales | P1 |
| FR-013 | Salud de conectores | P0 |
| FR-014 | Exportación GeoJSON | P1 |
| FR-015 | Comparar territorios | P1 |
| FR-016 | Calidad de fuentes | P1 |
| FR-017 | Recurrencia | P1 |
| FR-018 | API pública | P1 |
| FR-019 | Fuentes comerciales | P2 |
| FR-020 | Motor predictivo | P2 |

## 6. UX

Navegación inicial: **Map, Analytics, Sources, Settings**. Interfaz GIS/BI profesional donde la información prima sobre decoración.

El mapa debe alternar incidencias, clusters, heatmap y red viaria. Debe distinguir las zonas sin cobertura de las zonas sin incidencias.

## 7. Indicadores

- Event Density = Events / RoadLength(km), solo con denominador confiable.
- Recurrence Index: eventos, días distintos, categoría, distancia y fiabilidad.
- Source Coverage: cobertura territorial y temporal; no confundir ausencia de reportes con ausencia de problemas.
- Maintenance Priority queda fuera del MVP. En etapas futuras considerar defectos físicos, severidad, recurrencia, tráfico, meteorología, seguridad y coste. Hasta entonces, hablar de **Inspection Priority**.

## 8. Fuentes MVP

| Fuente | Datos | Cobertura | Función |
|---|---|---|---|
| DGT SRTI | Incidencias | España con excepciones territoriales | Fuente primaria |
| OpenStreetMap | Red viaria | Global | Geometría |
| Open-Meteo | Meteorología | Global | Enriquecimiento |

Preparar SCT, Trafikoa, 511; evaluar Road511 y proveedores comerciales. Preferir tres fuentes bien integradas a veinte conectores poco fiables.

## 9. Criterios de aceptación

### Sources / Data
Registro central, activación, salud, última actualización y procedencia. Ingerir DGT, OSM y meteorología histórica; normalizar, deduplicar y conservar payload.

### Map
Mapa mundial navegable, incidencias, heatmap, filtros, detalle, tramos y distinción entre ausencia de cobertura y ausencia de eventos.

### Analytics / Quality
Conteos por categoría/fuente, tendencias y filtros geográficos; mostrar fecha de actualización, datos incompletos y trazabilidad.

## 10. Roadmap

- **Fase 0 — Foundation:** inicialización, PostgreSQL/PostGIS, modelo canónico, Source Registry, raw storage y despliegue.
- **Fase 1 — First Data:** DGT SRTI, OSM, Open-Meteo, normalización, deduplicación, jobs y validación.
- **Fase 2 — Global Map:** MapLibre, red, eventos, filtros, clusters, heatmap y detalle.
- **Fase 3 — Analytics:** agregados, históricos, recurrencia, densidad, cobertura y comparativas.
- **Fase 4 — Expansion:** SCT, Trafikoa, 511, evaluación Road511 y nuevos proveedores.
- **Fase 5 — Intelligence:** anomalías, recurrencia, datos de pavimento e Inspection Priority; predicción solo con entrenamiento adecuado.

## 11. Métricas de éxito

Técnicas: fuentes, ejecuciones exitosas, latencia, registros, geolocalización, normalización y disponibilidad API.

Producto: países con datos, km representados, eventos históricos, porcentaje de red cubierta y zonas recurrentes. Un mapa completo visualmente no es éxito si la cobertura es desconocida o engañosa.

## 12. Riesgos

APIs inestables, datos inconsistentes, falta de históricos, cobertura desigual, duplicados, licencias restrictivas, confusión entre incidencias y baches y costes comerciales. Mitigación mediante conectores independientes, normalización, persistencia legal, Source Coverage, deduplicación y límites.

## 13. Decisiones no negociables

1. Modelo internacional.
2. No producto exclusivo de España.
3. Fuentes independientes.
4. Payload original conservado.
5. Red viaria mediante segmentos.
6. Soporte de formatos diferentes.
7. Cobertura explícita.
8. No afirmar baches sin evidencia física.
9. Open data first.
10. Preparado para proveedores comerciales.

## 14. Definition of Done

Una persona puede abrir la plataforma, explorar un mapa global, consultar incidencias reales disponibles, filtrar por fuente/categoría, inspeccionar tramos y ver indicadores agregados. Un desarrollador puede incorporar una fuente mediante un conector independiente sin modificar el núcleo.
