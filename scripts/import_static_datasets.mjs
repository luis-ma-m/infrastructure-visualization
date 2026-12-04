#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import pg from "pg";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");
const pythonExecutable = process.env.PYTHON ?? (process.platform === "win32" ? "python" : "python3");
const payload = JSON.parse(execFileSync(pythonExecutable, ["scripts/parse_static_datasets.py"], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 }));
if (payload.failures?.length) throw new Error(JSON.stringify(payload.failures));
const client = new pg.Client({ connectionString });
const nutsToArea = {
  ES61: ["ES-AN", "Andalucía"], ES24: ["ES-AR", "Aragón"], ES12: ["ES-AS", "Principado de Asturias"],
  ES53: ["ES-IB", "Illes Balears"], ES70: ["ES-CN", "Canarias"], ES13: ["ES-CB", "Cantabria"],
  ES42: ["ES-CM", "Castilla-La Mancha"], ES41: ["ES-CL", "Castilla y León"], ES51: ["ES-CT", "Cataluña"],
  ES52: ["ES-VC", "Comunitat Valenciana"], ES43: ["ES-EX", "Extremadura"], ES11: ["ES-GA", "Galicia"],
  ES30: ["ES-MD", "Comunidad de Madrid"], ES62: ["ES-MC", "Región de Murcia"], ES22: ["ES-NC", "Comunidad Foral de Navarra"],
  ES21: ["ES-PV", "País Vasco"], ES23: ["ES-RI", "La Rioja"], ES63: ["ES-CE", "Ceuta", "AUTONOMOUS_CITY"], ES64: ["ES-ML", "Melilla", "AUTONOMOUS_CITY"]
};
await client.connect();
try {
  await client.query("BEGIN");
  const boundariesUrl = "https://gisco-services.ec.europa.eu/distribution/v2/nuts/geojson/NUTS_RG_10M_2024_4326_LEVL_2.geojson";
  const boundaryResponse = await fetch(boundariesUrl, { headers: { "Accept": "application/geo+json" } });
  if (!boundaryResponse.ok) throw new Error("GISCO NUTS boundary download failed: " + boundaryResponse.status);
  const boundaryCollection = await boundaryResponse.json();
  let boundaryCount = 0;
  let communityCount = 0;
  let autonomousCityCount = 0;
  for (const feature of boundaryCollection.features ?? []) {
    const mapped = nutsToArea[feature.properties?.NUTS_ID];
    if (!mapped) continue;
    if (!feature.geometry || !["Polygon", "MultiPolygon"].includes(feature.geometry.type)) {
      throw new Error("Unexpected geometry for NUTS region " + feature.properties?.NUTS_ID);
    }
    await client.query(
      `INSERT INTO administrative_areas(code,name,level,geometry,source_name,source_version,source_license)
       VALUES ($1,$2,$3,
         ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($4),4326)),
         'Eurostat GISCO NUTS', 'NUTS 2024 · 1:10M', 'Eurostat GISCO data distribution terms')
       ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name, geometry=EXCLUDED.geometry,
         source_name=EXCLUDED.source_name, source_version=EXCLUDED.source_version,
         source_license=EXCLUDED.source_license, updated_at=now()`,
      [mapped[0], mapped[1], mapped[2] ?? "AUTONOMOUS_COMMUNITY", JSON.stringify(feature.geometry)]
    );
    boundaryCount++;
    if ((mapped[2] ?? "AUTONOMOUS_COMMUNITY") === "AUTONOMOUS_CITY") autonomousCityCount++;
    else communityCount++;
  }
  if (communityCount !== 17 || autonomousCityCount !== 2) {
    throw new Error("Expected 17 CCAA and 2 autonomous-city boundaries, imported " + communityCount + " and " + autonomousCityCount);
  }
  for (const datasetId of [...new Set(payload.records.map((r) => r.datasetId))]) {
    const datasetRecords = payload.records.filter((r) => r.datasetId === datasetId);
    const hash = datasetRecords[0].sourceSha256;
    const run = await client.query(
      `INSERT INTO static_dataset_import_runs(dataset_id, source_sha256, parser_version, status, rows_read, metadata)
       VALUES ($1,$2,$3,'RUNNING',$4,$5::jsonb) RETURNING id`,
      [datasetId, hash, payload.parserVersion, datasetRecords.length, JSON.stringify({ parser: payload.parserVersion })]
    );
    let imported = 0;
    for (const row of datasetRecords) {
      const result = await client.query(
        `INSERT INTO static_indicator_observations
          (dataset_id,indicator_code,geographic_level,area_code,area_name,period_year,value,unit,dimensions,source_row_reference,source_sha256,parser_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12)
         ON CONFLICT (dataset_id,indicator_code,geographic_level,area_code,period_year,dimensions,source_sha256) DO NOTHING`,
        [row.datasetId,row.indicatorCode,row.geographicLevel,row.areaCode,row.areaName,row.periodYear,row.value,row.unit,JSON.stringify(row.dimensions),row.sourceRowReference,row.sourceSha256,row.parserVersion]
      );
      imported += result.rowCount;
    }
    await client.query(
      `UPDATE static_dataset_import_runs SET status='SUCCEEDED', rows_imported=$2, finished_at=now()
       WHERE id=$1`,
      [run.rows[0].id, imported]
    );
    await client.query(
      `UPDATE indicator_datasets SET status='IMPORTED', source_sha256=$2, parser_version=$3,
         geographic_level=$4, unit=$5, imported_at=now(), updated_at=now()
       WHERE id=$1`,
      [datasetId,hash,payload.parserVersion,datasetRecords[0].geographicLevel,datasetRecords[0].unit]
    );
  }
  await client.query("COMMIT");
  console.log(JSON.stringify({ records: payload.records.length, datasets: 8, boundaries: boundaryCount, communities: communityCount, autonomousCities: autonomousCityCount, parserVersion: payload.parserVersion }));
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
