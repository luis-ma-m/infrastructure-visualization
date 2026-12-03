import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DgtSrtiRdfParserV1 } from "../src/lib/server/parsers/dgt-srti-rdf-v1.ts";
const parser=new DgtSrtiRdfParserV1();
const fixture=await readFile(new URL("./fixtures/dgt-srti-rdf-sample.xml",import.meta.url));
const input=(payload=fixture,contentType="application/rdf+xml")=>({rawRecordId:"00000000-0000-4000-8000-000000000001",sourceId:"dgt-srti",payload,contentType,fetchedAt:new Date("2026-12-02T10:00:00Z"),sourceUpdatedAt:null});
test("DGT SRTI RDF parser extracts events, GeoSPARQL WKT, WGS84 and provenance",async()=>{
 const result=await parser.parse(input());assert.equal(result.sourceItemCount,2);assert.equal(result.records.length,2);
 const accident=result.records.find(e=>e.category==="ACCIDENT");assert.ok(accident);
 assert.equal(accident.geometryWkt,"POINT(-3.7038 40.4168)");assert.equal(accident.roadName,"A-7");assert.equal(accident.status,"ACTIVE");
 assert.equal(accident.occurredAt,"2026-12-02T08:55:00.000Z");assert.equal(accident.sourceUpdatedAt,"2026-12-02T08:05:00.000Z");
 assert.equal(accident.expectedEndAt,"2026-12-02T10:00:00.000Z");assert.equal(accident.provenance.sourceVersion,"3");
 const unknown=result.records.find(e=>e.category==="UNKNOWN");assert.ok(unknown);assert.equal(unknown.geometryWkt,"POINT(-4.4214 36.7213)");
 assert.ok(result.warnings.some(w=>w.code==="UNMAPPED_SITUATION_TYPE"));
});
test("DGT SRTI parser rejects empty, malformed, DTD-bearing and unrecognizable RDF/XML",async()=>{
 await assert.rejects(()=>parser.parse(input(Buffer.from(" "))),/empty/);
 await assert.rejects(()=>parser.parse(input(Buffer.from("<rdf:RDF>"))),/Incomplete/);
 await assert.rejects(()=>parser.parse(input(Buffer.from('<!DOCTYPE rdf:RDF [<!ENTITY x SYSTEM "file:///etc/passwd">]><rdf:RDF/>'))),/DTD and entity declarations/);
 await assert.rejects(()=>parser.parse(input(Buffer.from("<rdf:RDF/>"))),/no recognizable SituationRecord/);
});
test("DGT SRTI parser refuses unknown CRS and out-of-range WKT coordinates",async()=>{
 const unknownCrs=Buffer.from(fixture.toString("utf8").replace("POINT(-3.7038 40.4168)","SRID=3857;POINT(-3.7038 40.4168)"));
 const badCoordinate=Buffer.from(fixture.toString("utf8").replace("POINT(-3.7038 40.4168)","POINT(-3.7038 140.4168)"));
 const first=await parser.parse(input(unknownCrs));
 const second=await parser.parse(input(badCoordinate));
 assert.equal(first.records.find(e=>e.category==="ACCIDENT")?.geometryWkt,null);
 assert.equal(second.records.find(e=>e.category==="ACCIDENT")?.geometryWkt,null);
});
test("DGT SRTI parser resolves RDF attributes by namespace URI, not a fixed prefix",async()=>{
 const aliased=Buffer.from(fixture.toString("utf8").replaceAll("rdf:","r:").replace('xmlns:rdf=','xmlns:r='));
 const result=await parser.parse(input(aliased));
 assert.equal(result.records.length,2);
 assert.ok(result.records.some(e=>e.category==="ACCIDENT"));
});
test("DGT SRTI parser requires RDF/XML media types",async()=>{
 assert.equal(parser.supports("application/rdf+xml; charset=utf-8"),true);assert.equal(parser.supports("application/json"),false);
 await assert.rejects(()=>parser.parse(input(fixture,"application/json")),/requires RDF\/XML/);
});