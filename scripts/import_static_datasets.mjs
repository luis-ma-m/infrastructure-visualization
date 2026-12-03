#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import pg from "pg";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is required");
const payload = JSON.parse(execFileSync("python3", ["scripts/parse_static_datasets.py"], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 }));
if (payload.failures?.length) throw new Error(JSON.stringify(payload.failures));
const client = new pg.Client({ connectionString });
await client.connect();
try {
  await client.query("BEGIN");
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
  console.log(JSON.stringify({ records: payload.records.length, datasets: 8, parserVersion: payload.parserVersion }));
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
