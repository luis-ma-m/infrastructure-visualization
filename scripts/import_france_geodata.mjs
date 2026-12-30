import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, basename, dirname } from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import pg from "pg";

const execFileAsync = promisify(execFile);
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
const pool = new pg.Pool({ connectionString: DATABASE_URL, ssl: process.env.DATABASE_SSL === "true" ? { rejectUnauthorized: true } : undefined, max: 3, connectionTimeoutMillis: 15000 });
const PAGE_SIZE = 1000;
const FRANCE_QUERY_BOUNDS = [[-6,41,10,52],[-62,15,-60,17],[-61.5,14,-60.5,15.2],[-55,2,-51,6],[55,-22,56,-20],[44.5,-13.5,45.7,-12]];
const FRANCE_GEOMETRY = { type: "MultiPolygon", coordinates: FRANCE_QUERY_BOUNDS.map(([west,south,east,north]) => [[[west,south],[east,south],[east,north],[west,north],[west,south]]]) };
const DATA_GOUV = "https://www.data.gouv.fr/api/1/datasets";
const RRN_RESOURCE_ID = "f0746f2a-fd67-450d-a557-ad66171a0389";
const MARKERS_RESOURCE_ID = "850d8a70-4607-4247-91ad-b24e6f315c8a";

function sha256(buffer) { return createHash("sha256").update(buffer).digest("hex"); }
function parsePgConnection(url) {
  const u = new URL(url);
  const esc = (v) => String(v ?? "").replaceAll("\\", "\\\\").replaceAll("'", "\\'");
  return "PG:" + ["host=" + esc(u.hostname), "port=" + esc(u.port || "5432"), "dbname=" + esc(decodeURIComponent(u.pathname.slice(1))), "user=" + esc(decodeURIComponent(u.username)), "password=" + esc(decodeURIComponent(u.password)), "sslmode=" + (process.env.DATABASE_SSL === "true" ? "require" : (u.searchParams.get("sslmode") || "prefer"))].join(" ");
}
async function request(url, timeout = 120000, attempt = 0) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), headers: { "user-agent": "RoadIntelligence-FranceGeodataImporter/1.0", accept: "application/json,application/geo+json,*/*" } });
  if (response.status >= 500 && attempt < 2) { await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1))); return request(url, timeout, attempt + 1); }
  if (!response.ok) throw new Error("HTTP " + response.status + " for " + url);
  return response;
}
async function resourceUrl(slug, resourceId) {
  const dataset = await (await request(DATA_GOUV + "/" + slug + "/")).json();
  const resource = (dataset.resources ?? []).find((item) => item.id === resourceId);
  if (!resource?.url) throw new Error("data.gouv resource not found: " + resourceId);
  return { url: resource.url, title: resource.title, format: resource.format };
}
async function saveRawCapture(sourceId, payload, contentType, metadata) {
  const hash = sha256(payload), client = await pool.connect();
  try {
    await client.query("BEGIN");
    const run = await client.query("INSERT INTO ingestion_runs(source_id,status,records_fetched,metadata) VALUES($1,'RUNNING',1,$2::jsonb) RETURNING id", [sourceId, JSON.stringify(metadata)]);
    const raw = await client.query("INSERT INTO raw_records(source_id,ingestion_run_id,content_hash,content_type,payload_bytes,payload_text,processing_status) VALUES($1,$2,$3,$4,$5,$6,'PENDING') RETURNING id", [sourceId, run.rows[0].id, hash, contentType, payload, contentType.includes("text") || contentType.includes("json") || contentType.includes("csv") || contentType.includes("xml") ? payload.toString("utf8") : null]);
    await client.query("COMMIT");
    return { runId: run.rows[0].id, rawRecordId: raw.rows[0].id, hash };
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
async function markRawProcessed(rawRecordId, parserVersion) { await pool.query("UPDATE raw_records SET processing_status='PROCESSED',processing_error=NULL,parser_version=$2 WHERE id=$1", [rawRecordId, parserVersion]); }
async function finishRun(runId, status, counts, metadata = {}) {
  await pool.query("UPDATE ingestion_runs SET status=$2,finished_at=now(),records_fetched=$3,records_inserted=$4,records_updated=$5,metadata=metadata||$6::jsonb WHERE id=$1", [runId, status, counts.fetched ?? 0, counts.inserted ?? 0, counts.updated ?? 0, JSON.stringify(metadata)]);
}
async function activateSource(sourceId, status = "ACTIVE", errorMessage = null) {
  await pool.query("UPDATE data_sources SET enabled=true,integration_status=$2,last_success_at=CASE WHEN $2='ACTIVE' THEN now() ELSE last_success_at END,last_error_at=CASE WHEN $3::text IS NULL THEN NULL ELSE now() END,last_error_message=$3,updated_at=now() WHERE id=$1", [sourceId, status, errorMessage]);
}
function prop(p, keys) {
  for (const key of keys) if (p?.[key] !== undefined && p[key] !== null && String(p[key]).trim()) return String(p[key]).trim();
  return null;
}
function mapAdminFeature(feature, level) {
  const p = feature.properties ?? {};
  const codeKeys = level === "REGION" ? ["insee_reg", "code", "insee"] : level === "DEPARTMENT" ? ["insee_dep", "code", "insee"] : ["insee_com", "code", "insee"];
  const nameKeys = level === "REGION" ? ["nom_reg", "nom_reg_m", "nom", "name"] : level === "DEPARTMENT" ? ["nom_dep", "nom_dep_m", "nom", "name"] : ["nom_com", "nom_com_m", "nom", "name"];
  const nationalCode = prop(p, codeKeys);
  const name = prop(p, nameKeys);
  if (!nationalCode || !name || !feature.geometry) return null;
  const parentNationalCode = level === "DEPARTMENT" ? prop(p, ["insee_reg", "codeRegion", "code_region"]) : level === "COMMUNE" ? prop(p, ["insee_dep", "codeDepartement", "code_departement"]) : null;
  const parentLevel = level === "DEPARTMENT" ? "REGION" : "DEPARTMENT";
  return { code: "FR:" + level + ":" + nationalCode, nationalCode, name, level, parentCode: parentNationalCode ? "FR:" + parentLevel + ":" + parentNationalCode : null, geometry: JSON.stringify(feature.geometry) };
}
async function importAdminLevel(level, endpoint) {
  const pageSize = level === "COMMUNE" ? 500 : PAGE_SIZE;
  const run = await pool.query("INSERT INTO ingestion_runs(source_id,status,metadata) VALUES('fr-admin-boundaries','RUNNING',$1::jsonb) RETURNING id", [JSON.stringify({ endpoint, level, sourceVersion: "IGN API Carto live", queryStrategy: "one valid Polygon per French territory bounding box" })]);
  const runId = run.rows[0].id;
  let fetched = 0, inserted = 0, rejected = 0, duplicates = 0;
  const seen = new Set();
  try {
    for (const [territoryIndex, [west, south, east, north]] of FRANCE_QUERY_BOUNDS.entries()) {
      let start = 0;
      const geom = { type: "Polygon", coordinates: [[[west,south],[east,south],[east,north],[west,north],[west,south]]] };
      while (true) {
        const params = new URLSearchParams({ geom: JSON.stringify(geom), _limit: String(pageSize), _start: String(start) });
        const url = "https://apicarto.ign.fr/api/limites-administratives/" + endpoint + "?" + params.toString();
        const response = await request(url);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!bytes.length) throw new Error("IGN returned an empty " + level + " page for territory " + territoryIndex);
        const payload = JSON.parse(bytes.toString("utf8"));
        if (!Array.isArray(payload.features)) throw new Error("IGN response is not a GeoJSON FeatureCollection for " + level + " territory " + territoryIndex);
        const capture = await saveRawCapture("fr-admin-boundaries", bytes, response.headers.get("content-type") ?? "application/geo+json", { endpoint, level, territoryIndex, territoryBounds: [west,south,east,north], pageStart: start, pageSize, rawRecordPurpose: "immutable paged boundary source payload" });
        const client = await pool.connect();
        let pageInserted = 0, pageRejected = 0, pageDuplicates = 0;
        try {
          await client.query("BEGIN");
          for (const feature of payload.features) {
            fetched++;
            const item = mapAdminFeature(feature, level);
            if (!item) { rejected++; pageRejected++; continue; }
            if (seen.has(item.code)) { duplicates++; pageDuplicates++; continue; }
            seen.add(item.code);
            const result = await client.query("INSERT INTO administrative_areas(code,name,level,parent_code,geometry,source_name,source_version,source_license,country_code,national_code) VALUES($1,$2,$3,$4,ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($5),4326)),3)),'IGN API Carto','IGN API Carto live','IGN API Carto','FR',$6) ON CONFLICT(code) DO UPDATE SET name=EXCLUDED.name,level=EXCLUDED.level,parent_code=EXCLUDED.parent_code,geometry=EXCLUDED.geometry,source_name=EXCLUDED.source_name,source_version=EXCLUDED.source_version,source_license=EXCLUDED.source_license,country_code='FR',national_code=EXCLUDED.national_code,updated_at=now() RETURNING (xmax=0) AS inserted", [item.code,item.name,item.level,item.parentCode,item.geometry,item.nationalCode]);
            if (result.rows[0].inserted) pageInserted++;
          }
          await client.query("COMMIT");
        } catch (error) { await client.query("ROLLBACK"); throw error; }
        finally { client.release(); }
        inserted += pageInserted;
        await markRawProcessed(capture.rawRecordId, "ign-admin-boundaries-v1");
        await finishRun(capture.runId, pageRejected ? "PARTIAL" : "SUCCEEDED", { fetched: payload.features.length, inserted: pageInserted }, { level, territoryIndex, pageStart: start, rawRecordId: capture.rawRecordId, rejected: pageRejected, duplicates: pageDuplicates });
        if (payload.features.length < pageSize) break;
        start += payload.features.length;
        if (start > 100000) throw new Error("IGN pagination exceeded safety bound for " + level + " territory " + territoryIndex);
        if (capture.rawRecordId === null) throw new Error("Raw capture missing");
      }
    }
    const minimum = { REGION: 13, DEPARTMENT: 90, COMMUNE: 30000 }[level];
    if (seen.size < minimum) throw new Error("France " + level + " import incomplete: " + seen.size + " unique features; expected at least " + minimum);
    const nationalCodes = Array.from(seen, (code) => code.slice(("FR:" + level + ":").length));
    const stale = await pool.query("DELETE FROM administrative_areas WHERE country_code=$1 AND level=$2 AND source_name=$3 AND NOT (national_code=ANY($4::text[]))", ["FR", level, "IGN API Carto", nationalCodes]);
    await finishRun(runId, rejected ? "PARTIAL" : "SUCCEEDED", { fetched, inserted, updated: Math.max(0, seen.size - inserted) }, { level, uniqueFeatures: seen.size, rejected, duplicates, staleFeaturesRemoved: stale.rowCount, territoryCount: FRANCE_QUERY_BOUNDS.length });
    return { level, fetched, inserted, rejected, duplicates, staleFeaturesRemoved: stale.rowCount, uniqueFeatures: seen.size, territoryCount: FRANCE_QUERY_BOUNDS.length };
  } catch (error) { await finishRun(runId, "FAILED", { fetched, inserted }, { level, error: String(error) }); await activateSource("fr-admin-boundaries", "DEGRADED", String(error)); throw error; }
}
async function importAdministrativeAreas() {
  const results = [];
  results.push(await importAdminLevel("REGION", "region"));
  results.push(await importAdminLevel("DEPARTMENT", "departement"));
  results.push(await importAdminLevel("COMMUNE", "commune"));
  await pool.query("INSERT INTO administrative_areas(code,name,level,parent_code,geometry,source_name,source_version,source_license,country_code,national_code) SELECT 'FR:COUNTRY:FR','France','COUNTRY',NULL,ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_UnaryUnion(ST_Collect(geometry))),3)),'IGN API Carto','IGN API Carto live','IGN API Carto','FR','FR' FROM administrative_areas WHERE country_code='FR' AND level='REGION' HAVING count(*)>=13 ON CONFLICT(code) DO UPDATE SET geometry=EXCLUDED.geometry,source_version=EXCLUDED.source_version,updated_at=now()");
  const totals = await pool.query("SELECT level,count(*)::int AS count FROM administrative_areas WHERE country_code='FR' GROUP BY level ORDER BY level");
  await pool.query("INSERT INTO source_coverage(source_id,country_code,coverage_type,coverage_description,geometry,metadata) SELECT 'fr-admin-boundaries','FR','NATIONAL','IGN administrative boundaries: metropolitan France and DROM regions, departments and communes',(SELECT geometry FROM administrative_areas WHERE code='FR:COUNTRY:FR'),$1::jsonb ON CONFLICT(source_id,country_code,coverage_type,coverage_description) DO UPDATE SET geometry=EXCLUDED.geometry,metadata=EXCLUDED.metadata", [JSON.stringify({ levels: totals.rows, source: "IGN API Carto", importedAt: new Date().toISOString() })]);
  await activateSource("fr-admin-boundaries");
  return { pages: results, totals: totals.rows };
}
async function downloadResource(slug, resourceId, directory, fileName) {
  const resource = await resourceUrl(slug, resourceId);
  const response = await request(resource.url, 300000);
  const payload = Buffer.from(await response.arrayBuffer());
  if (!payload.length) throw new Error("Empty dataset resource " + resourceId);
  const file = join(directory, fileName);
  await writeFile(file, payload);
  return { file, payload, resource, hash: sha256(payload) };
}
async function importShapeToPostgis(file, tableName, expectedName) {
  const extracted = join(dirname(file), tableName);
  await mkdir(extracted, { recursive: true });
  await execFileAsync("unzip", ["-q", "-o", file, "-d", extracted], { maxBuffer: 10 * 1024 * 1024 });
  const shapeFiles = [];
  async function walk(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) await walk(path);
      else if (item.name.toLowerCase().endsWith(".shp")) shapeFiles.push(path);
    }
  }
  await walk(extracted);
  if (!shapeFiles.length) throw new Error("No shapefile found in " + file);
  const selected = shapeFiles.find((path) => path.toLowerCase().includes(expectedName.toLowerCase())) ?? shapeFiles[0];
  const sidecars = await readdir(dirname(selected));
  const prjName = sidecars.find((name) => name.toLowerCase() === basename(selected).replace(/\.shp$/i, ".prj").toLowerCase());
  if (!prjName) throw new Error("Missing .prj source CRS file for " + basename(selected));
  const sourceCrsWkt = await readFile(join(dirname(selected), prjName), "utf8");
  await execFileAsync("ogr2ogr", ["-f","PostgreSQL",parsePgConnection(DATABASE_URL),selected,"-nln",tableName,"-overwrite","-lco","GEOMETRY_NAME=geom","-lco","FID=ogc_fid","-t_srs","EPSG:4326","-nlt","PROMOTE_TO_MULTI","-dim","XY"], { maxBuffer: 20 * 1024 * 1024 });
  return { tableName, selectedFile: basename(selected), availableShapefiles: shapeFiles.length, sourceCrsWkt };
}
async function importRoadLines(sourceId, tableName, downloaded, metadata) {
  const capture = await saveRawCapture(sourceId, downloaded.payload, "application/zip", { ...metadata, sourceUrl: downloaded.resource.url, sourceHash: downloaded.hash, rawPayload: "original source archive" });
  const shape = await importShapeToPostgis(downloaded.file, tableName, metadata.expectedName);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const count = await client.query("SELECT count(*)::int AS count FROM " + tableName + " WHERE geom IS NOT NULL AND ST_Dimension(ST_MakeValid(geom))=1");
    if (count.rows[0].count < metadata.minimum) throw new Error(sourceId + " geometry import too small: " + count.rows[0].count);
    const previousCount = await client.query("SELECT count(*)::int AS count FROM road_segments WHERE source_id=$1", [sourceId]);
    const inserted = await client.query("WITH source_rows AS (SELECT to_jsonb(s)-'geom'-'ogc_fid' AS props,(ST_Dump(ST_LineMerge(ST_CollectionExtract(ST_MakeValid(s.geom),2)))).geom AS line FROM " + tableName + " s WHERE s.geom IS NOT NULL), normalized AS (SELECT props,line,COALESCE(NULLIF(props->>'id',''),NULLIF(props->>'id_liaison',''),NULLIF(props->>'ID_LIAISON',''),NULLIF(props->>'id_route',''),NULLIF(props->>'ID_ROUTE',''),NULLIF(props->>'osm_id',''),NULLIF(props->>'way_id',''),'feature') || '-' || md5(encode(ST_AsEWKB(line),'hex')) AS external_id,COALESCE(NULLIF(props->>'name',''),NULLIF(props->>'nom',''),NULLIF(props->>'nom_route',''),NULLIF(props->>'route',''),NULLIF(props->>'Route',''),NULLIF(props->>'ROUTE','')) AS road_name,COALESCE(NULLIF(props->>'ref',''),NULLIF(props->>'road_reference',''),NULLIF(props->>'route',''),NULLIF(props->>'Route',''),NULLIF(props->>'ROUTE',''),NULLIF(props->>'nom_route','')) AS road_reference,COALESCE(NULLIF(props->>'classification',''),NULLIF(props->>'CLASSIFICATION',''),NULLIF(props->>'classe',''),NULLIF(props->>'CLASSE',''),NULLIF(props->>'highway',''),NULLIF(props->>'HIGHWAY',''),NULLIF(props->>'road_class','')) AS road_class,COALESCE(NULLIF(props->>'surface',''),NULLIF(props->>'surface_type','')) AS surface_type,COALESCE(NULLIF(props->>'longueur',''),NULLIF(props->>'Longueur',''),NULLIF(props->>'LONGUEUR',''),NULLIF(props->>'length_m',''),NULLIF(props->>'length',''),NULLIF(props->>'LENGTH','')) AS source_length FROM source_rows WHERE GeometryType(line)='LINESTRING' AND ST_NPoints(line)>=2) INSERT INTO road_segments(source_id,external_id,country_code,road_name,road_reference,road_class,surface_type,length_meters,geometry,properties) SELECT $1,external_id,'FR',road_name,road_reference,road_class,surface_type,COALESCE(NULLIF(regexp_replace(source_length,'[^0-9,.-]','','g'),'')::numeric::double precision,ST_Length(line::geography)),line,props||jsonb_build_object('sourceName',$2,'sourceVintage',$3,'sourceLicense',$4,'sourceHash',$5,'rawRecordId',$6,'sourceResource',$7,'sourceUrl',$8,'sourceCrsOriginalWkt',$9,'targetCrs','EPSG:4326','importedAt',now()) FROM normalized ON CONFLICT(source_id,external_id) DO UPDATE SET road_name=EXCLUDED.road_name,road_reference=EXCLUDED.road_reference,road_class=EXCLUDED.road_class,surface_type=EXCLUDED.surface_type,length_meters=EXCLUDED.length_meters,geometry=EXCLUDED.geometry,properties=EXCLUDED.properties,updated_at=now()", [sourceId, metadata.publisher, metadata.vintage, metadata.license, downloaded.hash, capture.rawRecordId, metadata.resourceId, downloaded.resource.url, shape.sourceCrsWkt]);
    if (previousCount.rows[0].count > 0 && inserted.rowCount < previousCount.rows[0].count * 0.8) throw new Error(sourceId + " snapshot is unexpectedly smaller than the current network; refusing to remove stale features.");
    const stale = await client.query("DELETE FROM road_segments WHERE source_id=$1 AND properties->>$2 IS DISTINCT FROM $3", [sourceId, "sourceHash", downloaded.hash]);
    const metrics = await client.query("SELECT count(*)::int AS count,COALESCE(sum(length_meters),0)::double precision AS length_meters FROM road_segments WHERE source_id=$1", [sourceId]);
    const invalid = await client.query("SELECT count(*)::int AS count FROM road_segments WHERE source_id=$1 AND (NOT ST_IsValid(geometry) OR ST_SRID(geometry)<>4326 OR ST_XMin(Box2D(geometry)) < -6 OR ST_XMax(Box2D(geometry)) > 10 OR ST_YMin(Box2D(geometry)) < 41 OR ST_YMax(Box2D(geometry)) > 52)", [sourceId]);
    if (invalid.rows[0].count > 0) throw new Error(sourceId + " has invalid or out-of-metropolitan-bounds geometry: " + invalid.rows[0].count);
    await client.query("INSERT INTO source_coverage(source_id,country_code,coverage_type,coverage_description,metadata) VALUES($1,'FR','NETWORK',$2,$3::jsonb) ON CONFLICT(source_id,country_code,coverage_type,coverage_description) DO UPDATE SET metadata=EXCLUDED.metadata", [sourceId, metadata.coverage, JSON.stringify({ featureCount: metrics.rows[0].count, networkLengthMeters: Math.round(metrics.rows[0].length_meters), sourceVintage: metadata.vintage, license: metadata.license, sourceHash: downloaded.hash, resourceTitle: downloaded.resource.title })]);
    await client.query("UPDATE raw_records SET processing_status='PROCESSED',processing_error=NULL,parser_version='fr-road-lines-v1' WHERE id=$1", [capture.rawRecordId]);
    await client.query("UPDATE ingestion_runs SET status='SUCCEEDED',finished_at=now(),records_inserted=$2,metadata=metadata||$3::jsonb WHERE id=$1", [capture.runId, inserted.rowCount, JSON.stringify({ ...shape, importedFeatureCount: inserted.rowCount, staleFeaturesRemoved: stale.rowCount, networkLengthMeters: Math.round(metrics.rows[0].length_meters) })]);
    await client.query("COMMIT");
    await activateSource(sourceId);
    return { sourceId, insertedOrUpdated: inserted.rowCount, staleFeaturesRemoved: stale.rowCount, ...metrics.rows[0], vintage: metadata.vintage, hash: downloaded.hash };
  } catch (error) {
    await client.query("ROLLBACK");
    await pool.query("UPDATE ingestion_runs SET status='FAILED',finished_at=now(),error_message=$2 WHERE id=$1", [capture.runId, String(error)]);
    await activateSource(sourceId, "DEGRADED", String(error));
    throw error;
  } finally { client.release(); }
}
async function importReferenceMarkers(directory) {
  const downloaded = await downloadResource("bornage-du-reseau-routier-national", MARKERS_RESOURCE_ID, directory, "bornes_rrn_2026.csv");
  const capture = await saveRawCapture("fr-rrn-benchmarking", downloaded.payload, "text/csv; charset=utf-8", { dataset: "Bornage du réseau routier national", vintage: "Bornes RRN 2026", license: "Licence Ouverte 2.0", sourceUrl: downloaded.resource.url, sourceHash: downloaded.hash, sourceCrs: "EPSG:2154" });
  const table = "fr_rrn_markers_staging";
  await execFileAsync("ogr2ogr", ["-f","PostgreSQL",parsePgConnection(DATABASE_URL),downloaded.file,"-nln",table,"-overwrite","-lco","FID=ogc_fid","-oo","AUTODETECT_TYPE=YES"], { maxBuffer: 10 * 1024 * 1024 });
  const client = await pool.connect();
  let result, staleMarkers, metrics;
  try {
    await client.query("BEGIN");
    const previousMarkers = await client.query("SELECT count(*)::int AS count FROM road_reference_markers WHERE source_id=$1", ["fr-rrn-benchmarking"]);
    result = await client.query("WITH p AS (SELECT to_jsonb(s) AS p FROM " + table + " s), parsed AS (SELECT p,COALESCE(p->>'Route',p->>'route') AS route,COALESCE(p->>'Département PR',p->>'Département_PR',p->>'Departement PR',p->>'Departement_PR',p->>'depPr',p->>'department') AS department,COALESCE(p->>'Concession PR',p->>'Concession_PR',p->>'concessionPr') AS concession,COALESCE(p->>'PR',p->>'pr') AS pr,COALESCE(p->>'Abs PR',p->>'Abs_PR',p->>'abs') AS abs_pr,COALESCE(p->>'Abs cumulée',p->>'Abs_cumulée',p->>'Abs cumulee',p->>'Abs_cumulee',p->>'abs_cumulee') AS abs_cumulative,COALESCE(p->>'Côté',p->>'Côté_',p->>'Cote',p->>'Cote_',p->>'cote') AS side,COALESCE(p->>'X',p->>'x') AS x,COALESCE(p->>'Y',p->>'y') AS y,COALESCE(p->>'Z',p->>'z') AS z FROM p), valid AS (SELECT *,md5(concat_ws('|',route,department,concession,pr,abs_pr,side)) AS external_id,replace(regexp_replace(x,'[^0-9,.-]','','g'),',','.')::double precision AS x_num,replace(regexp_replace(y,'[^0-9,.-]','','g'),',','.')::double precision AS y_num FROM parsed WHERE route IS NOT NULL AND x IS NOT NULL AND y IS NOT NULL) INSERT INTO road_reference_markers(source_id,external_id,road_reference,department_code,concessioned,pr,abscissa_meters,abs_pr_flag,cumulative_abscissa_meters,side,x_lambert93,y_lambert93,z_lambert93,geometry,source_attributes,source_vintage,source_hash) SELECT 'fr-rrn-benchmarking',external_id,route,CASE WHEN department ~ '^[0-9]$' THEN lpad(department,2,'0') ELSE department END,CASE WHEN upper(concession) IN ('C','TRUE','1','OUI') THEN true WHEN upper(concession) IN ('N','FALSE','0','NON') THEN false ELSE NULL END,NULLIF(replace(pr,',','.'),'')::numeric,CASE WHEN regexp_replace(abs_pr,'[^0-9,.-]','','g') ~ '[0-9]' THEN replace(regexp_replace(abs_pr,'[^0-9,.-]','','g'),',','.')::numeric ELSE NULL END,CASE WHEN lower(abs_pr) IN ('true','vrai','1','oui') THEN true WHEN lower(abs_pr) IN ('false','faux','0','non') THEN false ELSE NULL END,NULLIF(replace(abs_cumulative,',','.'),'')::numeric,side,x_num,y_num,CASE WHEN regexp_replace(z,'[^0-9,.-]','','g') ~ '[0-9]' THEN replace(regexp_replace(z,'[^0-9,.-]','','g'),',','.')::double precision ELSE NULL END,ST_Transform(ST_SetSRID(ST_MakePoint(x_num,y_num),2154),4326),p,'Bornes RRN 2026',$1 FROM valid ON CONFLICT(source_id,external_id,source_vintage) DO UPDATE SET road_reference=EXCLUDED.road_reference,department_code=EXCLUDED.department_code,concessioned=EXCLUDED.concessioned,pr=EXCLUDED.pr,abscissa_meters=EXCLUDED.abscissa_meters,abs_pr_flag=EXCLUDED.abs_pr_flag,cumulative_abscissa_meters=EXCLUDED.cumulative_abscissa_meters,side=EXCLUDED.side,x_lambert93=EXCLUDED.x_lambert93,y_lambert93=EXCLUDED.y_lambert93,z_lambert93=EXCLUDED.z_lambert93,geometry=EXCLUDED.geometry,source_attributes=EXCLUDED.source_attributes,source_hash=EXCLUDED.source_hash,imported_at=now()", [downloaded.hash]);
    if (previousMarkers.rows[0].count > 0 && result.rowCount < previousMarkers.rows[0].count * 0.8) throw new Error("RRN marker snapshot is unexpectedly smaller than the current dataset; refusing to remove stale markers.");
    staleMarkers = await client.query("DELETE FROM road_reference_markers WHERE source_id=$1 AND source_hash IS DISTINCT FROM $2", ["fr-rrn-benchmarking", downloaded.hash]);
    const controlPoint = await client.query("SELECT ST_Distance(ST_Transform(ST_SetSRID(ST_MakePoint(874095.036,6581663.758),2154),4326)::geography,ST_SetSRID(ST_MakePoint(5.262648647,46.312427013),4326)::geography) AS error_meters");
    if (Number(controlPoint.rows[0].error_meters) > 10) throw new Error("EPSG:2154 to EPSG:4326 control point failed: " + controlPoint.rows[0].error_meters + " metres.");
    metrics = await client.query("SELECT count(*)::int AS count,ST_SRID(ST_Collect(geometry)) AS srid,count(DISTINCT road_reference)::int AS routes,count(DISTINCT department_code)::int AS departments FROM road_reference_markers WHERE source_id=$1", ["fr-rrn-benchmarking"]);
    const invalid = await client.query("SELECT count(*)::int AS count FROM road_reference_markers WHERE source_id=$1 AND (NOT ST_IsValid(geometry) OR ST_SRID(geometry)<>4326 OR ST_X(geometry) < -6 OR ST_X(geometry) > 10 OR ST_Y(geometry) < 41 OR ST_Y(geometry) > 52)", ["fr-rrn-benchmarking"]);
    if (metrics.rows[0].count < 10000 || metrics.rows[0].srid !== 4326 || invalid.rows[0].count > 0) throw new Error("RRN marker import failed quality gates: " + JSON.stringify({ metrics: metrics.rows[0], invalid: invalid.rows[0].count }));
    await client.query("INSERT INTO source_coverage(source_id,country_code,coverage_type,coverage_description,metadata) VALUES('fr-rrn-benchmarking','FR','NETWORK','RRN 2026 PR markers for linear referencing; not a road geometry layer',$1::jsonb) ON CONFLICT(source_id,country_code,coverage_type,coverage_description) DO UPDATE SET metadata=EXCLUDED.metadata", [JSON.stringify({ markerCount: metrics.rows[0].count, staleMarkersRemoved: staleMarkers.rowCount, routeCount: metrics.rows[0].routes, departmentCount: metrics.rows[0].departments, sourceVintage: "Bornes RRN 2026", sourceCrs: "EPSG:2154", targetCrs: "EPSG:4326", controlPointErrorMeters: Number(controlPoint.rows[0].error_meters), sourceHash: downloaded.hash })]);
    await client.query("UPDATE raw_records SET processing_status='PROCESSED',processing_error=NULL,parser_version='fr-rrn-benchmarking-v1' WHERE id=$1", [capture.rawRecordId]);
    await client.query("UPDATE ingestion_runs SET status='SUCCEEDED',finished_at=now(),records_fetched=$2,records_inserted=$3,metadata=metadata||$4::jsonb WHERE id=$1", [capture.runId, metrics.rows[0].count, result.rowCount, JSON.stringify({ vintage: "Bornes RRN 2026", sourceHash: downloaded.hash, sourceUrl: downloaded.resource.url, sourceCrs: "EPSG:2154", targetCrs: "EPSG:4326", controlPointErrorMeters: Number(controlPoint.rows[0].error_meters), staleMarkersRemoved: staleMarkers.rowCount })]);
    await client.query("DROP TABLE IF EXISTS " + table);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally { client.release(); }
  await activateSource("fr-rrn-benchmarking");
  return { sourceId: "fr-rrn-benchmarking", insertedOrUpdated: result.rowCount, staleMarkersRemoved: staleMarkers.rowCount, ...metrics.rows[0], sourceHash: downloaded.hash };
}
async function main() {
  const selected = new Set((process.argv.find((arg) => arg.startsWith("--only="))?.slice(7) ?? "admin,rrn,markers,osm").split(","));
  const directory = await mkdtemp(join(tmpdir(),"france-geodata-"));
  const results = {};
  try {
    if (selected.has("admin")) results.admin = await importAdministrativeAreas();
    if (selected.has("rrn")) {
      const downloaded = await downloadResource("liaisons-du-reseau-routier-national",RRN_RESOURCE_ID,directory,"rrn_2026_metropole.zip");
      results.rrn = await importRoadLines("fr-rrn-network","fr_rrn_staging",downloaded,{publisher:"DGITM",vintage:"RRN 2026 metropolitan",license:"Licence Ouverte 2.0",coverage:"Metropolitan French national road network; RRN links only, including concessioned and non-concessioned sections",resourceId:RRN_RESOURCE_ID,expectedName:"rrn",minimum:1000});
    }
    if (selected.has("markers")) results.markers = await importReferenceMarkers(directory);
    if (selected.has("osm")) {
      const dataset = await (await request(DATA_GOUV + "/reseau-routier-dans-openstreetmap/")).json();
      const resource = (dataset.resources ?? []).find((item) => /format\s+shape/i.test(item.title ?? "") || (/shape/i.test(item.format ?? "") && /france métropolitaine/i.test(item.title ?? "")));
      if (!resource?.id) throw new Error("No public metropolitan OSM SHAPE resource found in data.gouv catalogue");
      const downloaded = await downloadResource("reseau-routier-dans-openstreetmap",resource.id,directory,"osm_roads_metropole.zip");
      results.osm = await importRoadLines("fr-osm-roads","fr_osm_staging",downloaded,{publisher:"OpenStreetMap contributors",vintage:"Latest published metropolitan extract",upstreamUpdateCadence:"daily",license:"ODbL 1.0 — © les contributeurs d'OpenStreetMap sous licence ODbL",coverage:"Metropolitan France OSM road extract; broad road classes, ODbL 1.0",resourceId:resource.id,expectedName:"road",minimum:10000});
    }
    console.log(JSON.stringify({status:"success",results},null,2));
  } finally { await rm(directory,{recursive:true,force:true}); await pool.end(); }
}
main().catch(async (error)=>{ const message = error instanceof Error ? error.message.slice(0,2000) : String(error); console.error("France geodata import failed:",error instanceof Error?error.stack:String(error)); const ids = ["fr-admin-boundaries","fr-rrn-network","fr-rrn-benchmarking","fr-osm-roads"]; await pool.query("UPDATE raw_records SET processing_status='FAILED',processing_error=$1 WHERE source_id=ANY($2::text[]) AND processing_status='PENDING' AND ingestion_run_id IN (SELECT id FROM ingestion_runs WHERE source_id=ANY($2::text[]) AND status='RUNNING')",[message,ids]).catch(()=>undefined); await pool.query("UPDATE ingestion_runs SET status='FAILED',finished_at=now(),error_message=$1 WHERE source_id=ANY($2::text[]) AND status='RUNNING'",[message,ids]).catch(()=>undefined); await pool.query("UPDATE data_sources SET integration_status='DEGRADED',last_error_at=now(),last_error_message=$1,updated_at=now() WHERE id=ANY($2::text[]) AND enabled=true",[message,ids]).catch(()=>undefined); await pool.end().catch(()=>undefined); process.exitCode=1; });
