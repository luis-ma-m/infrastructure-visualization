import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(request:NextRequest){
 const p=request.nextUrl.searchParams, country=(p.get("country")??"FR").toUpperCase(), year=p.get("year"), bbox=p.get("bbox");
 if(!/^[A-Z]{2}$/.test(country))return NextResponse.json({error:"Invalid country."},{status:400});
 const values:unknown[]=[country],where=["country_code=$1"];
 if(year){const y=Number(year);if(!Number.isInteger(y)||y<1900||y>2200)return NextResponse.json({error:"Invalid year."},{status:400});values.push(y);where.push(`survey_year=$${values.length}`);}
 if(bbox){const c=bbox.split(",").map(Number);if(c.length!==4||c.some(v=>!Number.isFinite(v))||c[0]<-180||c[2]>180||c[1]<-90||c[3]>90||c[0]>=c[2]||c[1]>=c[3])return NextResponse.json({error:"Invalid WGS84 bbox."},{status:400});values.push(...c);where.push(`geometry && ST_MakeEnvelope($${values.length-3},$${values.length-2},$${values.length-1},$${values.length},4326)`);}
 const limit=Number(p.get("limit")??2000);if(!Number.isInteger(limit)||limit<1||limit>10000)return NextResponse.json({error:"limit must be 1..10000."},{status:400});values.push(limit);
 try{const r=await getPool().query(`SELECT id,source_id AS "sourceId",external_id AS "externalId",road_reference AS "roadReference",department_code AS "departmentCode",survey_year AS "surveyYear",condition_class AS "conditionClass",side,length_meters AS "lengthMeters",source_vintage AS "sourceVintage",source_crs AS "sourceCrs",properties,ST_AsGeoJSON(geometry)::json AS geometry FROM road_section_conditions WHERE ${where.join(" AND ")} ORDER BY survey_year DESC,road_reference LIMIT $${values.length}`,values);return NextResponse.json({type:"FeatureCollection",features:r.rows.filter(x=>x.geometry).map(x=>({type:"Feature",id:x.id,geometry:x.geometry,properties:{...x,geometry:undefined}})),count:r.rowCount,truncated:r.rowCount===limit});}
 catch{return NextResponse.json({error:"Road section conditions unavailable; apply migration 0015 and import IQRN."},{status:503});}
}
