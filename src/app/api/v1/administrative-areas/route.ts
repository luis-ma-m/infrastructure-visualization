import { NextRequest, NextResponse } from "next/server";
import { getPool } from "@/lib/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LEVELS = new Set(["COUNTRY","AUTONOMOUS_COMMUNITY","AUTONOMOUS_CITY","PROVINCE","REGION","DEPARTMENT","COMMUNE"]);

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const country = (params.get("country") ?? "FR").toUpperCase();
  const level = (params.get("level") ?? "").toUpperCase();
  const parentCode = params.get("parentCode");
  const bbox = params.get("bbox");
  if (!/^[A-Z]{2}$/.test(country)) return NextResponse.json({error:"country must be a two-letter ISO code."},{status:400});
  if (level && !LEVELS.has(level)) return NextResponse.json({error:"Unsupported administrative level."},{status:400});
  const values: unknown[] = [country];
  const where = ["country_code=$1"];
  if (level) { values.push(level); where.push(`level=$${values.length}`); }
  if (parentCode) { values.push(parentCode); where.push(`parent_code=$${values.length}`); }
  if (bbox) {
    const c=bbox.split(",").map(Number);
    if(c.length!==4||c.some(v=>!Number.isFinite(v))||c[0]<-180||c[2]>180||c[1]<-90||c[3]>90||c[1]>=c[3]||c[0]>=c[2])
      return NextResponse.json({error:"bbox must be west,south,east,north WGS84 coordinates."},{status:400});
    values.push(...c);
    where.push(`geometry && ST_MakeEnvelope($${values.length-3},$${values.length-2},$${values.length-1},$${values.length},4326)`);
  }
  const limit=Number(params.get("limit")??500);
  if(!Number.isInteger(limit)||limit<1||limit>2000) return NextResponse.json({error:"limit must be 1..2000."},{status:400});
  values.push(limit);
  try {
    const result=await getPool().query(`SELECT code,name,level,parent_code AS "parentCode",national_code AS "nationalCode",source_name AS "sourceName",source_version AS "sourceVersion",source_license AS "sourceLicense",ST_AsGeoJSON(geometry)::json AS geometry FROM administrative_areas WHERE ${where.join(" AND ")} ORDER BY name LIMIT $${values.length}`,values);
    return NextResponse.json({type:"FeatureCollection",features:result.rows.map(row=>({type:"Feature",id:row.code,geometry:row.geometry,properties:{code:row.code,name:row.name,level:row.level,parentCode:row.parentCode,nationalCode:row.nationalCode,sourceName:row.sourceName,sourceVersion:row.sourceVersion,sourceLicense:row.sourceLicense}})),count:result.rowCount,filters:{country,level:level||null,parentCode,bbox}});
  } catch { return NextResponse.json({error:"Administrative areas unavailable; apply migration 0015 and import boundary data."},{status:503}); }
}
