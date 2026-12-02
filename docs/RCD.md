# RCD — Road Intelligence Platform

**Versión:** 0.1.0 · **Fecha:** 1 de diciembre de 2026 · **Estado:** Draft

## 1. Propósito

Construir una plataforma de agregación, normalización y análisis de datos sobre infraestructuras viarias, integrando fuentes públicas y privadas de distintos países y convirtiéndolas en información geográfica trazable.

### Principios
1. Source agnostic: el modelo interno no depende de un proveedor.
2. Geography agnostic: cualquier país o región.
3. Open data first.
4. API-first.
5. Historical by design, según licencia.
6. Trazabilidad de fuente, obtención y transformaciones.
7. Extensibilidad mediante conectores.
8. No false equivalence: una incidencia no es automáticamente un defecto del pavimento.

## 2. Fuentes prioritarias

| Fuente | Datos | Integración | Prioridad |
|---|---|---|---|
| DGT / NAP | Incidencias de tráfico | DATEX II / RDF | P0 |
| OpenStreetMap | Geometría y atributos viarios | Overpass / PBF | P0 |
| Open-Meteo | Meteorología histórica | REST / JSON | P1 |
| SCT Cataluña | Incidencias | DATEX II | P1 |
| Trafikoa País Vasco | Incidencias | DATEX II | P1 |
| 511 Open Data | Tráfico regional | API | P2 |
| Road511 | Eventos de EEUU y Canadá | REST | Evaluación |
| TomTom / HERE | Tráfico comercial | REST | Futuro |
| Waze for Cities | Reportes e incidencias | Acceso sujeto a acuerdo | Futuro |

Referencias:
- DGT NAP: https://nap.dgt.es/es/dataset
- DGT SRTI: https://nap.dgt.es/es/dataset/incidencias-de-trafico-srti-en-formato-lod-datex-ii
- RDF DGT: https://infocar.dgt.es/datex2/lod/dgt/incidencias.rdf
- DATEX II: https://docs.datex2.eu/
- National Access Points: https://transport.ec.europa.eu/transport-themes/smart-mobility/road/its-directive-and-action-plan/national-access-points_en
- OSM: https://wiki.openstreetmap.org/wiki/Overpass_API
- Geofabrik: https://download.geofabrik.de/
- Open-Meteo: https://open-meteo.com/en/docs/historical-weather-api
- 511: https://511.org/open-data
- Road511: https://road511.com/reference.html

DGT RDF declara actualización cada cinco minutos y no cubre Cataluña ni País Vasco. Los recursos DGT describen incidencias/condiciones de circulación, no un inventario de baches. Open-Meteo es enriquecimiento, no evidencia de deterioro. El acceso técnico no concede automáticamente derechos de almacenamiento o redistribución.

## 3. Arquitectura lógica

```text
DATA SOURCES -> SOURCE CONNECTORS -> RAW STORAGE
             -> NORMALIZATION ENGINE
             -> CANONICAL DATA STORE
             -> ANALYTICS ENGINE
             -> REST API + MAP INTERFACE
```

Componentes:
- **Source Registry:** identidad, proveedor, cobertura, categorías, formato, endpoint, autenticación, licencia, frecuencia, activación y último estado.
- **Ingestion Engine:** scheduling, retries con backoff, rate limits, errores, REST/XML/RDF/DATEX II/GeoJSON y backfills cuando existan.
- **Raw Storage:** payload inmutable, hash, fuente, fechas y estado de procesamiento.
- **Normalization Engine:** schema mapping, WGS84, fechas UTC, categorías, severidad, resolución de vías, deduplicación y conservación de originales.
- **Road Network Engine:** carreteras, segmentos, referencias, geometrías y áreas administrativas.
- **Analytics Engine:** agregaciones espaciales/temporales, recurrencia, densidad y cobertura.
- **API Layer:** consultas geográficas y analítica.

Contrato de adquisición implementado:

```ts
interface DataSourceConnector {
  readonly sourceId: string;
  getMetadata(): ConnectorMetadata;
  fetchLatest(): Promise<RawCapture>; // una respuesta original del proveedor
  healthCheck(): Promise<SourceHealth>;
}
```

`RawCapture` contiene los bytes originales (`Buffer`), content type, fecha de captura, timestamp del proveedor si existe y metadatos de transporte. No contiene eventos normalizados. La ingesta persiste una captura; un parser posterior la procesa desde almacenamiento, sin volver a llamar al proveedor.

El backfill, cuando sea necesario, se modelará como una capacidad opcional separada y no se simulará mediante `fetchLatest()`. El contrato normativo de parser, versionado, geometría, clasificación, timestamps, errores e histórico está en [docs/NORMALIZATION_CONTRACT.md](NORMALIZATION_CONTRACT.md).

## 4. Modelo canónico

### RoadEvent
Representa un acontecimiento comunicado por una fuente:
- id, sourceId, externalId
- category, subcategory, title, description
- severity, status
- geometry, latitude, longitude
- roadId, roadSegmentId
- countryCode, administrativeArea
- occurredAt, publishedAt, updatedAt, observedAt, expectedEndAt
- confidence, rawRecordId

### Categorías
ACCIDENT, ROADWORK, ROAD_CLOSURE, OBSTRUCTION, HAZARD, CONGESTION, WEATHER, ROAD_SURFACE, INFRASTRUCTURE_DEFECT, UNKNOWN.

No equiparar ACCIDENT, WEATHER o HAZARD con INFRASTRUCTURE_DEFECT. ROAD_SURFACE tampoco implica por sí solo un defecto físico confirmado.

### RoadSegment
id, LineString, countryCode, roadName, roadReference, roadClass, surfaceType, lengthMeters, sourceId, externalId.

### RoadObservation
Medición o reporte tipado separado de un evento: observationType, value, unit, geometry, roadSegmentId, observedAt, confidence y rawRecordId.

### Provenance
Toda entidad debe recuperar proveedor original, identificador externo, fechas de publicación/captura, versión del parser, transformaciones, licencia y confianza.

## 5. Raw data y deduplicación

No sobrescribir el payload original. Conservar su hash y poder reprocesarlo ante cambios del normalizador.

La deduplicación compara proximidad geográfica, tiempo, categoría, carretera, descripción e identificador externo. Nunca elimina los registros originales: crea un grupo reversible que mantiene todas las relaciones de procedencia.

## 6. Analítica

Métricas candidatas:
- Número de incidencias.
- Incidencias por km (solo con geometría completa y cobertura suficiente).
- Frecuencia, recurrencia y duración.
- Concentración espacial y evolución histórica.
- Exposición al tráfico cuando existan datos.

La priorización de mantenimiento requiere observaciones físicas de deterioro. Antes de ello, usar **Inspection Priority**, no prioridad certificada de reparación.

## 7. API propuesta

```text
GET /api/v1/sources
GET /api/v1/sources/{id}
GET /api/v1/sources/{id}/health
GET /api/v1/events
GET /api/v1/events/{id}
GET /api/v1/roads
GET /api/v1/road-segments
GET /api/v1/road-segments/{id}
GET /api/v1/analytics/overview
GET /api/v1/analytics/heatmap
GET /api/v1/analytics/timeseries
```

Consultas geográficas: bounding box, país, región, categoría, fechas, fuente y severidad.

## 8. Arquitectura técnica recomendada

- PostgreSQL + PostGIS.
- GeoJSON / WGS84.
- DATEX II como estándar de intercambio europeo.
- JSONB u object storage para payload raw.
- Procesos asíncronos.
- Next.js + TypeScript.
- MapLibre GL JS.
- Docker.
- Python solo cuando aporte valor real a parsing/geoprocesamiento.

No añadir Kafka, Kubernetes o microservicios sin necesidad demostrada.

## 9. Seguridad, licencias y cumplimiento

Minimizar datos personales; no reconstruir trayectorias individuales; respetar términos y licencias; diferenciar acceso gratuito de derechos de redistribución; proteger secretos mediante variables de entorno; no incluir tokens en logs. Respetar ODbL y atribución de OpenStreetMap.

## 10. Criterios de aceptación RCD

- Registrar fuentes sin cambiar el núcleo.
- Ejecutar conectores independientemente.
- Conservar payload original.
- Normalizar al menos dos formatos.
- Trazabilidad completa.
- Consultas por bounding box.
- Vincular incidencias con tramos.
- Conservar históricos permitidos.
- Deduplicación reversible.
- Registrar restricciones de redistribución.
- Añadir una fuente nueva sin alterar el modelo canónico.
