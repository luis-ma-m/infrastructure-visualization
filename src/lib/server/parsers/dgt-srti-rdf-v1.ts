import type { ParseResult, RawRecordForParsing, RawRecordParser } from "./types.ts";

type XmlNode = { name: string; local: string; namespace: string; attrs: Record<string,string>; ns: Record<string,string>; children: XmlNode[]; text: string };
type Value = { kind: "resource" | "literal"; value: string };
type Resource = { uri: string; types: string[]; properties: Map<string,Value[]> };
export interface DgtSrtiEvent {
  externalId: string; category: "ACCIDENT"|"ROADWORK"|"ROAD_CLOSURE"|"OBSTRUCTION"|"HAZARD"|"CONGESTION"|"WEATHER"|"ROAD_SURFACE"|"UNKNOWN";
  title: string; description: string|null; severity: string|null; status: "ACTIVE"|"CLEARED"|"PLANNED"|"UNKNOWN";
  geometryWkt: string|null; roadName: string|null; administrativeArea: string|null;
  occurredAt: string|null; publishedAt: string|null; sourceUpdatedAt: string|null; expectedEndAt: string|null;
  provenance: Record<string,unknown>;
}
const RDF="http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const DTX="http://cef.uv.es/lodroadtran18/def/transporte/dtx_srti#";
const GSP="http://www.opengis.net/ont/geosparql#";

function entity(s:string):string {
 return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(_,e:string)=>{
  const k=e.toLowerCase(); if(k==="amp")return "&"; if(k==="lt")return "<"; if(k==="gt")return ">";
  if(k==="quot")return '"'; if(k==="apos")return "'";
  const n=k.startsWith("#x")?parseInt(k.slice(2),16):parseInt(k.slice(1),10);
  if(!Number.isInteger(n)||n<0||n>0x10ffff||(n>=0xd800&&n<=0xdfff))throw Error("Invalid XML character reference");
  return String.fromCodePoint(n);
 });
}
function expanded(name:string,ns:Record<string,string>) {
 const i=name.indexOf(":"); const prefix=i<0?"":name.slice(0,i);
 return {namespace:ns[prefix]||"",local:i<0?name:name.slice(i+1)};
}
function attribute(node:XmlNode,namespace:string,name:string):string|null {
 for(const [key,value] of Object.entries(node.attrs)){
  const ex=expanded(key,node.ns);
  if(ex.namespace===namespace&&ex.local===name)return value;
 }
 return null;
}
function xmlTree(xml:string):XmlNode {
 if(Buffer.byteLength(xml)>20*1024*1024)throw Error("RDF/XML exceeds 20 MiB");
 if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error("DTD and entity declarations are forbidden");
 const root:XmlNode={name:"#doc",local:"#doc",namespace:"",attrs:{},ns:{},children:[],text:""};
 const stack=[root]; const re=/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/[^>]+>|<[^>]+>|[^<]+/g;
 let m:RegExpExecArray|null; let count=0;
 while((m=re.exec(xml))){
  const t=m[0]; if(t.startsWith("<!--")||t.startsWith("<?"))continue;
  if(t.startsWith("<![CDATA[")){stack[stack.length-1].text+=t.slice(9,-3);continue;}
  if(t.startsWith("</")){const n=stack.pop();if(!n||n===root||n.name!==t.slice(2,-1).trim())throw Error("Mismatched RDF/XML closing tag");continue;}
  if(t.startsWith("<")){
   const self=/\/>$/.test(t),inside=t.slice(1,self?-2:-1).trim(),nm=inside.match(/^([^\s/>]+)/);
   if(!nm)throw Error("Invalid RDF/XML element");
   const attrs:Record<string,string>={};const ar=/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;let a:RegExpExecArray|null;
   while((a=ar.exec(inside.slice(nm[1].length))))attrs[a[1]]=entity(a[2]??a[3]??"");
   const ns={...stack[stack.length-1].ns};
   for(const [k,v] of Object.entries(attrs)){if(k==="xmlns")ns[""]=v;else if(k.startsWith("xmlns:"))ns[k.slice(6)]=v;}
   const ex=expanded(nm[1],ns),node:XmlNode={name:nm[1],...ex,attrs,ns,children:[],text:""};
   stack[stack.length-1].children.push(node);if(++count>500000)throw Error("Too many RDF/XML nodes");
   if(!self)stack.push(node);
  } else stack[stack.length-1].text+=entity(t);
 }
 if(stack.length!==1)throw Error("Incomplete RDF/XML document");
 if(!root.children.length)throw Error("Empty RDF/XML document");
 return root;
}
function graphFrom(xml:string):Map<string,Resource>{
 const root=xmlTree(xml),g=new Map<string,Resource>();let blank=0;
 const ensure=(uri:string)=>{let r=g.get(uri);if(!r){r={uri,types:[],properties:new Map()};g.set(uri,r);}return r;};
 const add=(r:Resource,p:string,v:Value)=>{const a=r.properties.get(p)||[];a.push(v);r.properties.set(p,a);};
 const subject=(n:XmlNode)=>attribute(n,RDF,"about")|| (attribute(n,RDF,"ID")?"#"+attribute(n,RDF,"ID"):attribute(n,RDF,"nodeID")?"_:"+attribute(n,RDF,"nodeID"):"_:b"+(++blank));
 const visit=(n:XmlNode,forced?:string):string=>{
  const id=forced||subject(n),r=ensure(id);
  if(n.namespace&&n.namespace!==RDF&&n.local!=="Description"&&n.local!=="RDF")r.types.push(n.namespace+n.local);
  for(const c of n.children){
   const p=c.namespace+c.local,res=attribute(c,RDF,"resource"),node=attribute(c,RDF,"nodeID");
   if(res||node){const v=res||("_:"+node);if(c.namespace===RDF&&c.local==="type")r.types.push(v);else add(r,p,{kind:"resource",value:v});}
   else if(c.children.length){const nested=visit(c.children[0]);add(r,p,{kind:"resource",value:nested});}
   else if(c.text.trim())add(r,p,{kind:"literal",value:c.text.trim()});
  }
  return id;
 };
 const rdf=root.children.find(n=>n.namespace===RDF&&n.local==="RDF");
 for(const n of (rdf?rdf.children:root.children))visit(n);
 return g;
}
function local(uri:string){return uri.split(/[/#]/).filter(Boolean).pop()||uri;}
function vals(r:Resource|undefined,name:string):Value[]{if(!r)return[];const out:Value[]=[];for(const [p,v] of r.properties)if(local(p)===name)out.push(...v);return out;}
function lit(r:Resource|undefined,...names:string[]):string|null{for(const n of names){const v=vals(r,n).find(x=>x.kind==="literal")?.value;if(v)return v;}return null;}
function res(r:Resource|undefined,...names:string[]):string|null{for(const n of names){const v=vals(r,n).find(x=>x.kind==="resource")?.value;if(v)return v;}return null;}
function linked(g:Map<string,Resource>,r:Resource|undefined,...names:string[]):Resource|undefined{const id=res(r,...names);return id?g.get(id):undefined;}
function iso(v:string|null):string|null{if(!v||!/(Z|[+-]\d{2}:?\d{2})$/i.test(v))return null;const d=new Date(v);return Number.isFinite(d.getTime())?d.toISOString():null;}
function category(types:string[]):DgtSrtiEvent["category"]{
 const n=new Set(types.map(x=>local(x).toLowerCase()));
 if(n.has("accident"))return "ACCIDENT";if(n.has("roadworks"))return "ROADWORK";
 if(n.has("generalobstruction"))return "OBSTRUCTION";if(n.has("abnormaltraffic"))return "CONGESTION";
 if(n.has("weatherrelatedroadconditions")||n.has("poorenvironmentconditions"))return "WEATHER";
 if(n.has("roadsurfacecondition"))return "ROAD_SURFACE";return "UNKNOWN";
}
function validWktCoordinates(wkt:string):boolean{
 const body=wkt.match(/^[A-Z]+\s*(?:Z\s*)?\(([\s\S]+)\)$/i)?.[1];
 if(!body)return false;
 const chunks=body.split(",");
 if(!chunks.length)return false;
 return chunks.every(chunk=>{
  const numbers=chunk.match(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/g);
  if(!numbers||numbers.length<2)return false;
  const lon=Number(numbers[0]),lat=Number(numbers[1]);
  return Number.isFinite(lon)&&Number.isFinite(lat)&&lon>=-180&&lon<=180&&lat>=-90&&lat<=90;
 });
}
function geometry(g:Map<string,Resource>,r:Resource):{wkt:string|null;source:string|null}{
 const geom=linked(g,r,"hasGeometry"),wkt=lit(geom,"asWKT");
 if(wkt){
  const m=wkt.match(/^(?:<([^>]+)>\s*)?((?:SRID=\d+;\s*)?(?:POINT|LINESTRING|MULTIPOINT|MULTILINESTRING|POLYGON|MULTIPOLYGON|GEOMETRYCOLLECTION)\s*(?:Z\s*)?\([\s\S]+\))$/i);
  if(m&&(!m[1]||/(CRS84|4326)$/i.test(m[1]))){
   const srid=m[2].match(/^SRID=(\d+);/i);
   if(srid&&srid[1]!=="4326")return{wkt:null,source:"unsupported-or-invalid-wkt"};
   const normalized=m[2].replace(/^SRID=4326;\s*/i,"");
   if(validWktCoordinates(normalized))return{wkt:normalized,source:"GeoSPARQL asWKT"};
  }
  return{wkt:null,source:"unsupported-or-invalid-wkt"};
 }
 const loc=linked(g,r,"hasLocationReference");if(!loc)return{wkt:null,source:null};
 const pairs:number[][]=[],seen=new Set<string>();
 const walk=(x:Resource,d:number)=>{if(d>8||seen.has(x.uri))return;seen.add(x.uri);
  const a=lit(x,"lon"),b=lit(x,"lat");if(a!==null&&b!==null){const lon=Number(a),lat=Number(b);if(Number.isFinite(lon)&&Number.isFinite(lat)&&lon>=-180&&lon<=180&&lat>=-90&&lat<=90)pairs.push([lon,lat]);}
  for(const vs of x.properties.values())for(const v of vs)if(v.kind==="resource"){const next=g.get(v.value);if(next)walk(next,d+1);}
 };walk(loc,0);
 const unique=pairs.filter((p,i)=>pairs.findIndex(q=>q[0]===p[0]&&q[1]===p[1])===i);
 if(unique.length===1)return{wkt:"POINT("+unique[0].join(" ")+")",source:"WGS84 point coordinates"};
 if(unique.length>1)return{wkt:"LINESTRING("+unique.map(p=>p.join(" ")).join(",")+")",source:"WGS84 linear reference endpoints"};
 return{wkt:null,source:null};
}
function road(g:Map<string,Resource>,r:Resource):string|null{
 const start=linked(g,r,"hasLocationReference");if(!start)return null;
 const q=[{r:start,d:0}],seen=new Set<string>();
 while(q.length){const x=q.shift()!;if(x.d>7||seen.has(x.r.uri))continue;seen.add(x.r.uri);
  const n=lit(x.r,"roadNumber");if(n)return n;
  for(const vs of x.r.properties.values())for(const v of vs)if(v.kind==="resource"){const next=g.get(v.value);if(next)q.push({r:next,d:x.d+1});}
 }return null;
}
function validityDate(g:Map<string,Resource>,r:Resource,which:"Beginning"|"End"):string|null{
 const validity=linked(g,r,"hasValidity"),period=linked(g,validity,"validityTimeSpecification");
 const instant=linked(g,period,which==="Beginning"?"hasBeginning":"hasEnd");return iso(lit(instant,"inXSDDateTime"));
}
export class DgtSrtiRdfParserV1 implements RawRecordParser<DgtSrtiEvent>{
 readonly sourceId="dgt-srti";readonly parserVersion="dgt-srti-rdf-v1";
 supports(type:string){return /application\/rdf\+xml|application\/xml|text\/xml/i.test(type);}
 async parse(input:RawRecordForParsing):Promise<ParseResult<DgtSrtiEvent>>{
  if(!this.supports(input.contentType))throw Error("DGT SRTI parser requires RDF/XML");
  const xml=input.payload.toString("utf8");if(!xml.trim())throw Error("DGT SRTI RDF/XML capture is empty");
  const g=graphFrom(xml),linkedRecords=new Set<string>();
  for(const r of g.values())for(const [p,vs] of r.properties)if(local(p)==="hasSituationRecord")for(const v of vs)if(v.kind==="resource")linkedRecords.add(v.value);
  const candidates=[...g.values()].filter(r=>linkedRecords.has(r.uri)||(r.types.length>0&&(r.properties.has(DTX+"situationRecordVersion")||r.properties.has(DTX+"situationRecordVersionTime")||r.properties.has(GSP+"hasGeometry")||r.properties.has(DTX+"hasLocationReference"))));
  if(!candidates.length)throw Error("DGT SRTI RDF graph contains no recognizable SituationRecord resources");
  const records:DgtSrtiEvent[]=[],rejected:ParseResult<DgtSrtiEvent>["rejected"]=[],warnings:ParseResult<DgtSrtiEvent>["warnings"]=[];
  const seen=new Set<string>();
  for(const r of candidates){
   if(seen.has(r.uri)){rejected.push({sourceItemId:r.uri,code:"DUPLICATE_SITUATION_RECORD",message:"Duplicate RDF SituationRecord subject"});continue;}seen.add(r.uri);
   const types=r.types.map(local),cat=category(types),geo=geometry(g,r),roadName=road(g,r);
   if(!geo.wkt)warnings.push({sourceItemId:r.uri,code:"MISSING_OR_UNSUPPORTED_GEOMETRY",message:"SituationRecord retained without map geometry"});
   if(cat==="UNKNOWN")warnings.push({sourceItemId:r.uri,code:"UNMAPPED_SITUATION_TYPE",message:"DATEX II type retained without canonical category mapping"});
   const valid=linked(g,r,"hasValidity"),validity=res(valid,"hasValidityStatus")||lit(valid,"hasValidityStatus")||"";
   const statusToken=local(validity).toLowerCase();
   const severityRaw=res(r,"severity")||lit(r,"severity");
   const comment=lit(r,"generalPublicComment","comment","description","situationDescription");
   const sourceCreated=iso(lit(r,"situationRecordCreationTime")),sourceVersion=iso(lit(r,"situationRecordVersionTime"));
   const occurredAt=validityDate(g,r,"Beginning"),expectedEndAt=validityDate(g,r,"End");
   const area=lit(linked(g,r,"hasLocationReference"),"hasAdministrativeAreaOfPoint","hasAdministrativeAreaOfLinearSection");
   const typeName=types.find(x=>x!=="SituationRecord")||types[0]||"Traffic event";
   records.push({
    externalId:r.uri,category:cat,title:typeName.replace(/([a-z])([A-Z])/g,"$1 $2"),
    description:[comment,roadName].filter(Boolean).join(" · ")||null,
    severity:severityRaw?local(severityRaw):null,
    status:statusToken==="active"?"ACTIVE":statusToken==="planned"?"PLANNED":"UNKNOWN",
    geometryWkt:geo.wkt,roadName,administrativeArea:area,occurredAt,publishedAt:sourceCreated,sourceUpdatedAt:sourceVersion,expectedEndAt,
    provenance:{provider:"DGT SRTI",sourceSubject:r.uri,sourceTypes:types,sourceVersion:lit(r,"situationRecordVersion"),
     sourceVersionTime:lit(r,"situationRecordVersionTime"),sourceCreationTime:lit(r,"situationRecordCreationTime"),
     sourceSeverity:severityRaw,sourceValidityStatus:validity,sourceValidityStart:occurredAt,sourceValidityEnd:expectedEndAt,
     sourceComment:comment,roadName,administrativeArea:area,geometrySource:geo.source,parserVersion:this.parserVersion}
   });
  }
  return{records,rejected,warnings,sourceItemCount:candidates.length};
 }
}
