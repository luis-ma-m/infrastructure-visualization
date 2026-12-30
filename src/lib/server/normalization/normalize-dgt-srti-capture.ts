import { getPool } from "../db.ts";
import { DgtSrtiRdfParserV1 } from "../parsers/dgt-srti-rdf-v1.ts";
export interface SrtiRawRecordRow { id:string;source_id:string;ingestion_run_id:string|null;payload_bytes:Buffer;content_type:string;content_hash:string;fetched_at:Date|string;source_updated_at:Date|string|null; }
export async function normalizeDgtSrtiCapture(row:SrtiRawRecordRow){
 const parser=new DgtSrtiRdfParserV1();
 if(!parser.supports(row.content_type))throw Error("DGT SRTI capture content type is not supported");
 let parsed;
 try{parsed=await parser.parse({rawRecordId:row.id,sourceId:row.source_id,payload:row.payload_bytes,contentType:row.content_type,fetchedAt:new Date(row.fetched_at),sourceUpdatedAt:row.source_updated_at?new Date(row.source_updated_at):null});}
 catch(error){
  const message=error instanceof Error?error.message.slice(0,1000):"DGT SRTI parser failed";
  await getPool().query("UPDATE raw_records SET processing_status='FAILED',processing_error=$2,parser_version=$3 WHERE id=$1",[row.id,message,parser.parserVersion]);
  if(row.ingestion_run_id)await getPool().query("UPDATE ingestion_runs SET status='FAILED',finished_at=now(),error_message=$2 WHERE id=$1",[row.ingestion_run_id,"DGT SRTI normalization failed"]);
  await getPool().query("UPDATE data_sources SET integration_status='DEGRADED',last_error_at=now(),last_error_message=$1,updated_at=now() WHERE id='dgt-srti'",[message]);throw error;
 }
 const client=await getPool().connect();let inserted=0,updated=0,historyInserted=0;
 try{
  await client.query("BEGIN");await client.query("SELECT pg_advisory_xact_lock(hashtext('dgt-srti-normalization'),0)");
  const current=await client.query("SELECT processing_status,parser_version FROM raw_records WHERE id=$1 FOR UPDATE",[row.id]);
  if(!current.rowCount)throw Error("DGT SRTI raw capture no longer exists");
  if(current.rows[0].processing_status==="PROCESSED"&&current.rows[0].parser_version===parser.parserVersion){
   await client.query("COMMIT");return{rawRecordId:row.id,sourceId:"dgt-srti",parserVersion:parser.parserVersion,sourceItems:parsed.sourceItemCount,accepted:parsed.records.length,rejected:parsed.rejected.length,warnings:parsed.warnings.length,replayed:true,eventsInserted:0,eventsUpdated:0,historySnapshotsInserted:0,diagnostics:{rejected:parsed.rejected,warnings:parsed.warnings}};
  }
  const newer=await client.query("SELECT MAX(fetched_at) AS latest FROM raw_records WHERE source_id='dgt-srti' AND processing_status='PROCESSED' AND id<>$1",[row.id]);
  if(newer.rows[0]?.latest&&new Date(newer.rows[0].latest).getTime()>new Date(row.fetched_at).getTime()){
   await client.query("UPDATE raw_records SET processing_status='IGNORED',processing_error=NULL,parser_version=$2 WHERE id=$1",[row.id,parser.parserVersion]);
   if(row.ingestion_run_id)await client.query("UPDATE ingestion_runs SET status='SUCCEEDED',finished_at=now(),metadata=metadata||$2::jsonb WHERE id=$1",[row.ingestion_run_id,JSON.stringify({parserVersion:parser.parserVersion,skippedStaleCapture:true})]);
   await client.query("COMMIT");return{rawRecordId:row.id,sourceId:"dgt-srti",parserVersion:parser.parserVersion,sourceItems:parsed.sourceItemCount,accepted:parsed.records.length,rejected:parsed.rejected.length,warnings:parsed.warnings.length,skippedStaleCapture:true,eventsInserted:0,eventsUpdated:0,historySnapshotsInserted:0,diagnostics:{rejected:parsed.rejected,warnings:parsed.warnings}};
  }
  for(const event of parsed.records){
   const snapshot={...event,sourceId:"dgt-srti",parserVersion:parser.parserVersion,rawRecordId:row.id,contentHash:row.content_hash};
   const sql="INSERT INTO road_events(source_id,raw_record_id,external_id,category,title,description,severity,status,geometry,country_code,administrative_area,occurred_at,published_at,source_updated_at,expected_end_at,parser_version,provenance) VALUES('dgt-srti',$1,$2,$3,$4,$5,$6,$7,CASE WHEN $8::text IS NULL THEN NULL ELSE ST_GeomFromText($8,4326) END,'ES',$9,$10,$11,$12,$13,$14,$15::jsonb) ON CONFLICT(source_id,external_id) WHERE external_id IS NOT NULL DO UPDATE SET raw_record_id=EXCLUDED.raw_record_id,category=EXCLUDED.category,title=EXCLUDED.title,description=EXCLUDED.description,severity=EXCLUDED.severity,status=EXCLUDED.status,geometry=EXCLUDED.geometry,administrative_area=EXCLUDED.administrative_area,occurred_at=EXCLUDED.occurred_at,published_at=EXCLUDED.published_at,source_updated_at=EXCLUDED.source_updated_at,expected_end_at=EXCLUDED.expected_end_at,parser_version=EXCLUDED.parser_version,provenance=EXCLUDED.provenance,updated_at=now() RETURNING id,(xmax=0) AS inserted";
   const saved=await client.query(sql,[row.id,event.externalId,event.category,event.title,event.description,event.severity,event.status,event.geometryWkt,event.administrativeArea,event.occurredAt,event.publishedAt,event.sourceUpdatedAt,event.expectedEndAt,parser.parserVersion,JSON.stringify({...event.provenance,sourceId:"dgt-srti",externalId:event.externalId,rawRecordId:row.id,contentHash:row.content_hash,parserVersion:parser.parserVersion})]);
   const eventId=String(saved.rows[0].id);if(saved.rows[0].inserted)inserted++;else updated++;
   const history=await client.query("INSERT INTO road_event_history(road_event_id,raw_record_id,parser_version,normalized_snapshot) VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(road_event_id,raw_record_id,parser_version) DO NOTHING RETURNING id",[eventId,row.id,parser.parserVersion,JSON.stringify(snapshot)]);
   if(history.rowCount)historyInserted++;
  }
  const metadata=JSON.stringify({parserVersion:parser.parserVersion,accepted:parsed.records.length,rejected:parsed.rejected,warnings:parsed.warnings,historySnapshotsInserted:historyInserted});
  await client.query("UPDATE raw_records SET processing_status='PROCESSED',processing_error=NULL,parser_version=$2 WHERE id=$1",[row.id,parser.parserVersion]);
  const partial=parsed.rejected.length>0;
  if(row.ingestion_run_id)await client.query("UPDATE ingestion_runs SET status=$2,finished_at=now(),records_fetched=$3,records_inserted=$4,records_updated=$5,metadata=metadata||$6::jsonb WHERE id=$1",[row.ingestion_run_id,partial?"PARTIAL":"SUCCEEDED",parsed.sourceItemCount,inserted,updated,metadata]);
  const sourceError=partial?`DGT SRTI normalization rejected ${parsed.rejected.length} of ${parsed.sourceItemCount} source items`:null;
  await client.query("UPDATE data_sources SET integration_status=$1,last_success_at=now(),last_error_at=CASE WHEN $2 THEN now() ELSE NULL END,last_error_message=$3,updated_at=now() WHERE id='dgt-srti'",[partial?"DEGRADED":"ACTIVE",partial,sourceError]);await client.query("COMMIT");
 }catch(error){await client.query("ROLLBACK").catch(()=>undefined);console.error("DGT SRTI normalization persistence failed",{rawRecordId:row.id,errorName:error instanceof Error?error.name:"UnknownError"});throw error;}
 finally{client.release();}
 return{rawRecordId:row.id,sourceId:"dgt-srti",parserVersion:parser.parserVersion,sourceItems:parsed.sourceItemCount,accepted:parsed.records.length,rejected:parsed.rejected.length,warnings:parsed.warnings.length,eventsInserted:inserted,eventsUpdated:updated,historySnapshotsInserted:historyInserted,eventsWithoutGeometry:parsed.records.filter(e=>!e.geometryWkt).length,diagnostics:{rejected:parsed.rejected,warnings:parsed.warnings}};
}