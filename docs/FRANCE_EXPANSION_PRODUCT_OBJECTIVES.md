# Product objectives — Geographic expansion to France

**Status:** Product scope and source specification for the France expansion PR  
**Date:** 30 December 2026  
**Target country code:** `FR`  
**First implementation principle:** public, machine-readable sources that can be fetched directly without credentials, API keys, account creation, private agreements or manual approval.

## 1. Product objective

Expand Road Intelligence Platform from Spain to France using the existing international data model and ingestion pipeline. France must appear as another country in the same product: one map, one event and road-network model, common filters and analytics, country-aware source coverage, and traceable provenance.

The expansion must not be a France-only fork. Existing Spanish functionality, source IDs, parsers and datasets must remain operational and unaffected.

### Product outcomes

1. Display a reliable French road-network layer, including at minimum the national road network and a broad metropolitan network.
2. Display genuinely public French road events and circulation restrictions from official machine-readable feeds.
3. Enrich the map and analytics with historical road crashes, annual traffic volumes, traffic observations and pavement-condition data as separate data products.
4. Support French territorial navigation at region, department and commune levels.
5. Expose data provenance, update time, licence, geographic coverage and known gaps for every source.
6. Distinguish no data, no reported event, unavailable feed and a region outside the source's coverage.
7. Make it possible to add further countries without changing the canonical ingestion and map contracts.

### Out of scope

- Building a separate France application or a second map stack.
- Using authenticated Bison Futé Action B/C feeds or restricted concessionaire feeds as a dependency of this PR.
- Scraping interactive websites where a direct public data feed exists.
- Treating every traffic observation as an incident or every crash record as a current hazard.
- Claiming that the public feeds cover the entire French road network.
- Inferring pavement defects from a traffic incident.
- Adding cameras: no sufficiently comprehensive, nationally reusable public camera catalogue has been verified for this first expansion.
- Requesting API credentials, private access, partnerships or approval during the implementation of this PR.

## 2. Definition of directly usable

A source is in the implementation scope only when its data can be fetched with an ordinary HTTPS request, without login, API key, account, client secret, allowlisting or one-off authorisation. It must have a public documentation/catalogue page and sufficiently clear reuse terms.

Publicly downloadable ZIP/CSV/GeoJSON/XML files count as direct sources even if periodically updated rather than exposed through a query API. An official website that only displays a map, or a dataset whose download requires credentials, does not count.

Classifications:
- **Direct / P0:** public endpoint or download available without authentication; suitable for immediate connector/import work.
- **Direct / P1:** public files available without authentication, but specialised parsing, data modelling or quality work is required.
- **Deferred / restricted:** useful source, but access depends on credentials, application, agreement, or an unverified endpoint; excluded from implementation dependencies.
- **Candidate / validation:** public catalogue exists but endpoint, schema, cadence or reuse terms still need hands-on validation.

## 3. Source catalogue — direct implementation scope

### 3.1 Live incidents: Bison Futé — DIR public events

- **Proposed source ID:** `fr-bison-fute-dir-events`
- **Publisher:** DGITM / Direction des Infrastructures de Transport; services des Directions Interdépartementales des Routes (DIR).
- **Data:** state road events published for the non-conceded national road network, including road incidents and disruptions.
- **Format:** one XML file per event in the public directory.
- **Direct endpoint:** https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/Evenementiel-DIR/grt/RRN/
- **Official access/terms explanation:** https://www.bison-fute.gouv.fr/donnees-sur-le-rrn.html
- **Access:** no login or password for the public DIR open-data stream.
- **Licence:** Bison Futé identifies this public DIR feed with open-data.fr terms; confirm precise notice and attribution in implementation metadata.
- **Geographic coverage:** events managed by DIR on non-conceded RRN; not all municipal roads, not all concessionaire motorways, and not a complete national traffic picture.
- **Refresh:** live/updated event files; directory index exposes per-file modification timestamps. Poll conservatively and use conditional requests where supported.
- **Use in product:** current operational event markers and event timeline.
- **Canonical model:** `road_events`, only where an XML item is a genuine time-bounded event. Keep provider event ID, original event type/status/times and source location in provenance.
- **Important caveat:** inspect actual XML examples, lifecycle and identifier stability before mapping absence to clearance. Absence from a later directory must not automatically clear an event.
- **Priority:** P0.

### 3.2 Live traffic observations: Bison Futé — QTV-DIR

- **Proposed source ID:** `fr-bison-fute-qtv-dir`
- **Publisher:** DGITM / DIR.
- **Data:** traffic measurements including flow/intensity, speed and occupancy where provided by the feed.
- **Files:** `qtvDir.xml`, `refDir.csv`, `date.txt`.
- **Direct directory:** https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/QTV-DIR/
- **Official information:** https://www.bison-fute.gouv.fr/donnees-sur-le-rrn.html and https://www3.bison-fute.gouv.fr/action-b.html
- **Access:** public, no login/password for DIR traffic measurement data.
- **Licence:** public State open-data feed; retain its published licence/attribution notice and check redistribution terms before republishing raw files.
- **Geographic coverage:** DIR sensor network, not uniform coverage of every road or all French territory.
- **Cadence:** the official material describes approximately six-minute measurement updates; actual file freshness must be measured and shown.
- **Use in product:** traffic intensity/speed/occupancy layer, source freshness and later exposure analytics.
- **Canonical model:** `road_observations` or a dedicated traffic-observation entity, not `road_events`. Preserve measurement timestamp, unit, station/reference identity and `refDir.csv` join.
- **Priority:** P0.

### 3.3 Live traffic state: Bison Futé — public Traficolor DIR streams

- **Proposed source ID pattern:** `fr-bison-fute-traficolor-dir-{area}` (one source/coverage record per actual directory).
- **Publisher:** DGITM / DIR.
- **Data:** traffic-state snapshots (including congestion/traffic conditions where supplied).
- **Direct directory root:** https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/TRAFICOLOR-DIR/
- **Official access explanation:** https://www3.bison-fute.gouv.fr/action-b.html
- **Access:** publicly exposed DIR feeds without login/password.
- **Coverage:** multiple regional/urban sub-networks. Do not label as national coverage; enumerate discovered subdirectories and their spatial scope individually.
- **Format/cadence:** XML snapshots; validate exact schema and update frequency per subfeed.
- **Use in product:** current traffic-state visualisation and, if time/value semantics permit, traffic observation history.
- **Canonical model:** observations or separately typed traffic-state snapshots. Never create accidents from congestion observations.
- **Priority:** P1 after sample parsing and coverage inventory.

### 3.4 Circulation regulations and road restrictions: DiaLog public export

- **Proposed source ID:** `fr-dialog-regulations`
- **Publisher:** DGITM / DiaLog.
- **Data:** national database of digitised traffic/parking regulations. The public export includes permanent and temporary restrictions, including road/vehicle circulation prohibition, speed limits, parking bans and alternating traffic.
- **Preferred direct endpoint:** https://dialog.beta.gouv.fr/api/regulations/datex.xml
- **Legacy endpoint (deprecated):** https://dialog.beta.gouv.fr/api/regulations.xml — redirects to the preferred endpoint and should not be hard-coded in new implementation.
- **CSV endpoint:** https://dialog.beta.gouv.fr/api/regulations/csv
- **Documentation:** https://dialog.beta.gouv.fr/api/doc
- **data.gouv service record:** https://www.data.gouv.fr/dataservices/flux-datex-ii-des-restrictions-de-circulation
- **Access:** public GET export, no authentication. Do not confuse it with DiaLog's private write API, which requires client credentials.
- **Licence:** reuse conditions should be read from current dataset/API metadata and retained per capture; only enable redistribution if the applicable terms allow it.
- **Coverage:** only authorities/regulations actually contributed and published into DiaLog. It is not a complete register of every French municipal order.
- **Format:** DATEX II XML; public API also exports CSV.
- **Use in product:** planned/current road restrictions, closure/limit layers, and contextual information on impacted sections.
- **Canonical model:** `road_events` only for time-bounded restrictions; permanent regulations need a distinct regulation/road-rule concept or careful status semantics. Preserve legal order link/identifier if supplied.
- **Important caveat:** DiaLog states the feed has no legal force; only the official traffic order is legally authoritative. Do not present exported data as legal advice or a substitute for the order.
- **Priority:** P0.

### 3.5 National road network: RRN Liaisons

- **Proposed source ID:** `fr-rrn-network`
- **Publisher:** Ministry of Ecological Transition / DGITM.
- **Dataset:** https://www.data.gouv.fr/datasets/liaisons-du-reseau-routier-national
- **Data:** national road links/sections, road name/reference, length, beginning/end coordinates or linear referencing attributes including PR, department, concession indicator and abscissa.
- **Files:** metropolitan France Shapefile/MapInfo and CSV resources; overseas-department editions also published separately.
- **Access/licence:** direct downloads, no authentication; Licence Ouverte / Open Licence.
- **Refresh:** annual vintage is published; dataset includes a 2026 metropolitan edition.
- **Coverage:** RRN, not local roads; distinguish concessioned and non-concessioned sections.
- **Use in product:** authoritative national-road geometry/reference layer and route/section context.
- **Canonical model:** `road_segments`; add attributes for route, concession flag, national ID, PR system, source vintage and coordinate system.
- **Priority:** P0.

### 3.6 National road reference markers: Bornage RRN

- **Proposed source ID:** `fr-rrn-benchmarking`
- **Publisher:** Ministry of Ecological Transition / DGITM.
- **Dataset:** https://www.data.gouv.fr/datasets/bornage-du-reseau-routier-national
- **Data:** road reference points/markers with route, PR, department, concession flag, abscissa, side/direction and Lambert-93 X/Y/Z coordinates.
- **Files:** CSV, including a 2026 metropolitan file, and historical vintages.
- **Access/licence:** direct public download, no authentication; Licence Ouverte / Open Licence.
- **Use in product:** linear referencing and event/crash/pavement segment location resolution.
- **Canonical model:** reference table and geometry; not standalone incidents.
- **Critical geometry rule:** source coordinates are Lambert-93 (EPSG:2154), not WGS84. Transform explicitly using PostGIS/PROJ before writing EPSG:4326.
- **Priority:** P0.

### 3.7 Road classification: Classification du réseau routier national

- **Proposed source ID:** `fr-rrn-classification`
- **Publisher:** Ministry of Ecological Transition / DGITM.
- **Dataset:** https://www.data.gouv.fr/datasets/classification-du-reseau-routier-national
- **Data:** national network classification into motorways, national roads, motorway links and national-road links, plus references and concession attributes.
- **Files:** CSV and Shapefile vintages; 2025 edition listed.
- **Access/licence:** direct download, no authentication; Licence Ouverte.
- **Use in product:** enrich road segments with a consistent official road class.
- **Canonical model:** join to `road_segments` by robust route/section matching; retain source matching confidence and unmatched metrics.
- **Priority:** P1 (after RRN road geometry and reference import).

### 3.8 Full metropolitan road network: magOSM road extract

- **Proposed source ID:** `fr-osm-roads` (or a global `osm` source with FR extract jobs; avoid duplicate provider identities).
- **Publisher:** OpenStreetMap contributors; French extract service catalogued by data.gouv.fr.
- **Dataset:** https://www.data.gouv.fr/datasets/reseau-routier-dans-openstreetmap
- **Data:** daily extract of the metropolitan French road network from OSM, filtered across motorway, trunk, primary, secondary, tertiary, unclassified, residential, service, pedestrian, living street and track classes.
- **Access:** public WMS/WFS and downloadable/queryable data; no authentication for the published service.
- **Licence:** ODbL 1.0; include required attribution and assess share-alike obligations for derived databases.
- **Coverage:** metropolitan France; this catalogue entry does not establish whole overseas-territory coverage.
- **Refresh:** daily extract.
- **Use in product:** broad road geometry beyond RRN, visual context and road-segment matching fallback.
- **Canonical model:** `road_segments` or a dedicated OSM road table. Preserve OSM ID/version/tags; do not overwrite official RRN attributes with OSM tags.
- **Priority:** P0.

### 3.9 Detailed topography/transport geometry: IGN BD TOPO

- **Proposed source ID:** `fr-ign-bd-topo`
- **Publisher:** Institut national de l'information géographique et forestière (IGN).
- **Dataset:** https://www.data.gouv.fr/datasets/bd-topo-r
- **Data:** 3D vector description of territory and infrastructure, including transport theme; metric precision. Unique stable object identifiers since BD TOPO 3.0.
- **Access:** public downloadable editions; no credentials required.
- **Licence:** Licence Ouverte 2.0.
- **Refresh:** quarterly editions; BD TOPO Express weekly and differential editions are also described by IGN.
- **Coverage:** France as specified by the product edition; confirm overseas territory packaging before asserting full France coverage.
- **Use in product:** higher-quality national transport geometry and attributes, complementing OSM/RRN.
- **Canonical model:** road segments and ancillary transport infrastructure. Do not blindly duplicate all transport objects into the road-segment table.
- **Priority:** P1; download, schema inspect and compare against RRN/OSM before choosing the subset.

### 3.10 Administrative boundaries: IGN API Carto

- **Proposed source ID:** `fr-admin-boundaries`
- **Publisher:** IGN.
- **Documentation:** https://apicarto.ign.fr/api/doc/limites-administratives
- **Base URL:** https://apicarto.ign.fr/api/limites-administratives
- **Endpoints:** `/region`, `/departement`, `/commune`.
- **Data/format:** GeoJSON FeatureCollections; WGS84 / EPSG:4326; GET and POST; filters by attributes and geometry.
- **Access:** open API, no authentication.
- **Use in product:** map navigation, administrative aggregation, French source coverage and analytics.
- **Canonical model:** `administrative_areas`; support `REGION`, `DEPARTMENT`, `COMMUNE` plus ISO country `FR`, INSEE codes and parent/child hierarchy.
- **Priority:** P0.

### 3.11 Historical road crashes: ONISR BAAC

- **Proposed source ID:** `fr-onisr-baac`
- **Publisher:** ONISR / Ministry of Interior.
- **Dataset:** https://www.data.gouv.fr/datasets/bases-de-donnees-annuelles-des-accidents-corporels-de-la-circulation-routiere-annees-de-2005-a-2025
- **Documentation:** https://www.onisr.securite-routiere.gouv.fr/outils-statistiques/open-data
- **Data:** bodily-injury crashes recorded by law enforcement. Four annual linked tables: Caract (accident characteristics), Lieux (location), Véhicules and Usagers.
- **Access/licence:** public annual CSV download, no authentication; Licence Ouverte / Open Licence.
- **Coverage:** Metropolitan France; DROM and other overseas territories depending on year. Dataset currently includes 2005–2025.
- **Refresh:** annual releases; current catalogue was updated 1 December 2026.
- **Use in product:** historical road-safety analysis, spatial patterns, severity/exposure metrics and recurrence.
- **Canonical model:** preferably a dedicated crash fact model with one record per `Num_Acc`, linked to vehicles/users. Do not create a new live `road_event` per vehicle or person.
- **Location caveats:** BAAC can contain WGS84 coordinates, road number + PR + linear offset, partial address, or only commune. Keep location precision and source fields. Do not replace missing coordinates with a commune centroid as if it were the crash point.
- **Comparability caveat:** the hospitalized-injury definition changed in 2018; do not compare this indicator naïvely across that break.
- **Priority:** P0 for historical dataset ingestion, P1 for advanced analytics.

### 3.12 Annual average daily traffic: TMJA RRN

- **Proposed source ID:** `fr-rrn-tmja`
- **Publisher:** Ministry of Ecological Transition / DGITM.
- **Dataset:** https://www.data.gouv.fr/datasets/trafic-moyen-journalier-annuel-sur-le-reseau-routier-national
- **Data:** annual mean daily traffic by road section, measurement year, counting method, TMJA and heavy-vehicle ratio.
- **Location:** section coordinates or RRN linear referencing (PR, department, concession flag, abscissa).
- **Files:** annual CSV and Shapefile; 2024 edition listed.
- **Access/licence:** public download, no authentication; Licence Ouverte.
- **Coverage:** RRN datasets; confirm which resource is conceded/non-conceded before describing its extent.
- **Use in product:** traffic exposure denominator and section context; relate crash/event density to measured traffic where compatible.
- **Canonical model:** section-level dated `road_observations` or dedicated traffic-statistics table.
- **Priority:** P1.

### 3.13 Pavement condition: IQRN 2019+

- **Proposed source ID:** `fr-rrn-iqrn`
- **Publisher:** Ministry of Ecological Transition / DGITM.
- **Dataset:** https://www.data.gouv.fr/datasets/classes-detat-des-chaussees-du-reseau-routier-national-non-concede-a-partir-de-2019
- **Data:** road-surface condition classes based on LIDAR surface surveys, automated distress detection and classification. Classes include good (BE), medium (EM), poor (ME) and undetermined (nd).
- **Location/geometry:** sections up to 5 km; 200 m segmentation available in 2020–2022 resources. Some data use Lambert-93; some localisation uses PR, department, concession flag, abscissa and side.
- **Files:** downloadable Shapefile/ZIP resources for 2019–2022.
- **Access/licence:** public direct download, no authentication; Licence Ouverte.
- **Coverage:** non-conceded RRN only, not the whole road network.
- **Freshness:** dataset-level last update 20 September 2024; resources currently through 2022. This is historical condition evidence, not live condition.
- **Use in product:** pavement-condition layer and inspection prioritisation evidence.
- **Canonical model:** dedicated line-section condition observation with survey year, condition class, side, surface and source geometry; do not put road-line geometries in the existing area-only `territorial_indicators` table.
- **Comparability:** methodology changed drastically in 2019. Keep pre-2019 0–20 index datasets separate; do not directly merge scores/classes.
- **Priority:** P1, high product value.

## 4. Sources explicitly excluded from direct implementation

| Source | Why excluded now | Future action (not a PR dependency) |
|---|---|---|
| Bison Futé Action B national feed | Requires identifiers/login under the national access point | Could request access after public DIR implementation is stable |
| Bison Futé Action C national feed | Requires identifiers/login under the national access point | Could request access separately |
| Bison Futé SCA concessionaire feed | Restricted or requires contacting the data distributor; some fields only available after request | Evaluate terms and coverage only if access is granted |
| Alert-C national location reference table | Bison Futé indicates users should contact the diffusion service for the reference table | Use RRN PR/abscissa data first; request later if needed |
| TomTom / Michelin real-time data | Commercial/operator access, contact or contract needed | Not part of open-data expansion |
| DiaLog write API | Requires client ID and secret and eligible organisational access | Public read export is the in-scope service instead |

These are not to be silently registered as available sources, and the platform must not show them as connected.

## 5. Product UX and coverage requirements

1. Add France as a first-class selectable country in the existing global map and analytics filters.
2. Add French administrative drill-down: region → department → commune.
3. Display French source coverage as explicit polygons/segments/areas where possible, not as the whole country by default.
4. Each source record must display publisher, endpoint/catalogue, data category, access type, licence, last successful capture, last processed capture, freshness and error state.
5. Add separate layer toggles for live incidents, circulation restrictions, traffic observations, road network, historical crashes, TMJA and pavement condition.
6. Add a visible distinction between live/current, periodic measurements, annual historical datasets and static reference geometry.
7. Map event and line geometry only after validation; invalid or missing geometry remains unlocated and countable.
8. Do not infer a zero-event area from a source that does not cover it.
9. Analytics must filter by country and source coverage. Density denominators must use known covered road length only.
10. Display data vintages on historical/reference layers (e.g. BAAC year, TMJA year, IQRN survey year, RRN publication vintage).

## 6. Cross-cutting engineering objectives

### Source and ingestion

- Each source has a unique stable source ID, provider, country code, endpoint, format, access kind, licence and coverage description.
- Implement connectors conforming to the current `DataSourceConnector` interface.
- Capture exact original bytes in `raw_records`; preserve SHA-256, HTTP metadata, capture time and provenance.
- Parsing happens from persisted raw captures, never by parser-side network fetch.
- Every parser is versioned and immutable. Fixes affecting output ship under a new version.
- Reprocessing a capture with the same parser version must be idempotent.
- Item-level errors should be isolated; malformed individual records must not discard a valid feed.
- Rate limits, timeouts, response size limits, redirect policy and conditional fetch behaviour must be explicit.
- Source health must represent real endpoint reachability and parse success separately.

### Geometry and French road referencing

- Canonical storage is PostGIS SRID 4326; GeoJSON order is longitude, latitude.
- Transform EPSG:2154 (Lambert-93) explicitly with PROJ/PostGIS. Never relabel projected coordinates as WGS84.
- Preserve original CRS and raw coordinates in provenance.
- Treat RRN PR + abscissa as linear referencing, not a geographic point. Resolve only when route, department, concession status, direction/side and reference data allow a defensible match.
- Keep source geometries as received; apply geometry validity, bounds and geometry-type checks before persistence.
- Track geocoding precision and match confidence. Do not manufacture a precise point from commune-only BAAC records.

### Data-model changes required

- Extend `administrative_areas.level` to include `REGION`, `DEPARTMENT`, `COMMUNE` (or replace the national-specific enum with a generic controlled level and `country_code`).
- Persist French INSEE codes and parent-area hierarchy. Do not coerce INSEE codes into Spanish CCAA/province semantics.
- Create section-level pavement condition storage with `LINESTRING` geometry, source vintage, survey year, condition class, side/direction and linear-reference attributes.
- Use section-level traffic observations for TMJA; current point/area models should not lose section geometry or year.
- Keep BAAC linked crash tables as one crash fact per `Num_Acc`; model vehicle/user detail separately or in child tables.
- Ensure all French events carry `country_code = 'FR'` and source provenance.
- Avoid using one generic `road_events` category to conflate traffic state, historical crashes and pavement defects.

## 7. Recommended delivery phases

### Phase 0 — country and geometry foundation (P0)

- Seed France country metadata and administrative hierarchy.
- Import IGN region/department/commune boundaries.
- Import RRN 2026 metropolitan roads and PR markers; explicitly transform Lambert-93.
- Import daily OSM road extract or public WFS as broad complementary road geometry.
- Confirm segment rendering and GeoJSON geometry validity on map at country, region and road scales.

### Phase 1 — live public data (P0)

- Implement Bison Futé public DIR event connector and parser.
- Implement QTV-DIR capture + paired reference file + parser for traffic observations.
- Implement DiaLog public DATEX II export connector/parser.
- Register coverage and freshness separately for each network/feed.
- Verify IDs and event lifecycle before any automatic clear/expiry behaviour.

### Phase 2 — historical and engineering intelligence (P1)

- Import BAAC 2025 first; backfill older years after robust schema handling.
- Import TMJA section traffic vintages.
- Import IQRN 2019–2022 sections into a dedicated model.
- Add BD TOPO transport theme after field-level comparison against RRN/OSM.
- Add RRN road-classification enrichments.

### Phase 3 — hardening and coverage completeness (P1/P2)

- Inventory all public Traficolor directories, their exact geographic limits and current schemas.
- Extend sources to DROM/COM only when source-specific coverage and CRS are verified.
- Investigate open departmental/metropolitan feeds for secondary-road incidents, counts, works and pavement data.
- Add automated quality/freshness metrics and unmatched-reference reporting.

## 8. Acceptance criteria

### Product

- [ ] France is selectable in the existing global map without a separate app or map implementation.
- [ ] User can navigate region, department and commune boundaries.
- [ ] Map shows French RRN geometry and a broad OSM network with provenance and dataset vintage.
- [ ] Public Bison Futé DIR events are represented as real events after real-payload validation.
- [ ] DiaLog restrictions are distinguished from unexpected events and show the source's non-legal disclaimer.
- [ ] QTV-DIR data is represented as measured traffic observations, not incident markers.
- [ ] BAAC is available as historical crash analysis, not a live feed.
- [ ] TMJA and IQRN layers are visibly time-stamped and not presented as current/live.
- [ ] Coverage gaps are explicit; no false claim of complete French coverage.

### Data and engineering

- [ ] All in-scope connectors work without credentials or manual access.
- [ ] Raw captures are immutable and include content hash, capture time and original payload.
- [ ] Parser versions, diagnostics and reprocessing are auditable and idempotent.
- [ ] EPSG:2154 geometry transforms correctly to EPSG:4326, validated with control points.
- [ ] BAAC missing/low-precision locations remain unlocated or explicitly coarse.
- [ ] Road-reference matching stores confidence and never fabricates a road-segment assignment.
- [ ] All imported datasets retain publisher, licence, source URL, version/year and checksum.
- [ ] Existing ES sources and workflows remain unchanged.
- [ ] Automated tests cover normal, malformed, empty, duplicate, stale and partial payloads.

## 9. Risks and explicit limitations

- DIR and RRN-based traffic events are not equivalent to nationwide all-road coverage.
- Public feeds may change structure; store raw captures and use contract tests.
- DiaLog coverage depends on authority contribution; not every municipality or order is represented.
- OSM offers broad road coverage but carries ODbL obligations and community data quality variation.
- BD TOPO is detailed but should be imported selectively to avoid duplicate/overlapping road geometry and excessive storage.
- BAAC geolocation quality varies; historical injuries/definitions have breaks.
- TMJA and IQRN are section-specific and use French linear referencing; naive point joins will be inaccurate.
- IQRN public files are historical and non-conceded RRN only; they are not a live national pavement sensor.
- A visually continuous national map must not be treated as evidence of equal data coverage.

## 10. Source reference list

1. Bison Futé — RRN traffic, access and data formats: https://www.bison-fute.gouv.fr/donnees-sur-le-rrn.html
2. Bison Futé — direct DIR event directory: https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/Evenementiel-DIR/grt/RRN/
3. Bison Futé — QTV-DIR directory: https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/QTV-DIR/
4. Bison Futé — Traficolor DIR root: https://tipi.bison-fute.gouv.fr/bison-fute-ouvert/publicationsDIR/TRAFICOLOR-DIR/
5. Bison Futé — Action B data access information: https://www3.bison-fute.gouv.fr/action-b.html
6. DiaLog — public API documentation: https://dialog.beta.gouv.fr/api/doc
7. DiaLog — public DATEX II export service: https://www.data.gouv.fr/dataservices/flux-datex-ii-des-restrictions-de-circulation
8. DiaLog — public export endpoint: https://dialog.beta.gouv.fr/api/regulations/datex.xml
9. RRN national links: https://www.data.gouv.fr/datasets/liaisons-du-reseau-routier-national
10. RRN markers: https://www.data.gouv.fr/datasets/bornage-du-reseau-routier-national
11. RRN classification: https://www.data.gouv.fr/datasets/classification-du-reseau-routier-national
12. OSM metropolitan road network extract: https://www.data.gouv.fr/datasets/reseau-routier-dans-openstreetmap
13. IGN BD TOPO: https://www.data.gouv.fr/datasets/bd-topo-r
14. IGN API Carto administrative boundaries: https://apicarto.ign.fr/api/doc/limites-administratives
15. ONISR BAAC 2005–2025: https://www.data.gouv.fr/datasets/bases-de-donnees-annuelles-des-accidents-corporels-de-la-circulation-routiere-annees-de-2005-a-2025
16. ONISR Open Data: https://www.onisr.securite-routiere.gouv.fr/outils-statistiques/open-data
17. TMJA on RRN: https://www.data.gouv.fr/datasets/trafic-moyen-journalier-annuel-sur-le-reseau-routier-national
18. IQRN condition classes 2019+: https://www.data.gouv.fr/datasets/classes-detat-des-chaussees-du-reseau-routier-national-non-concede-a-partir-de-2019
