#!/usr/bin/env python3
"""Import the eight committed Spanish XLSX files into canonical JSON records.

The script uses only the Python standard library. It preserves source locators,
units, dimensions and source hashes; it never creates road-level geometry.
"""
from __future__ import annotations
import hashlib, json, re, sys, zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "database/migrations/static_data/ES"
NS = {"m":"http://schemas.openxmlformats.org/spreadsheetml/2006/main","r":"http://schemas.openxmlformats.org/officeDocument/2006/relationships"}
PARSER_VERSION = "es-static-xlsx/1.0.0"
FILES = {
 "Deterioro_pavimento_gravedad_territorial.xlsx": ("pavement-deterioration","pavement_deterioration_share","AUTONOMOUS_COMMUNITY"),
 "Indice_peligrosidad_RCE.xlsx": ("road-danger-index","road_danger_index","COUNTRY"),
 "Longitud_red_por_titularidad.xlsx": ("network-length-ownership","network_length","COUNTRY"),
 "Mortalidad_lesiones_graves_Espana.xlsx": ("road-safety-outcomes","road_safety_outcome","COUNTRY"),
 "Necesidades_inversion_campanas_historicas.xlsx": ("investment-needs","investment_need","COUNTRY"),
 "Red_gran_capacidad_por_comunidad.xlsx": ("high-capacity-network","high_capacity_network_length","AUTONOMOUS_COMMUNITY"),
 "Trafico_por_tipo_de_carretera.xlsx": ("traffic-by-road-type","traffic_volume","COUNTRY"),
 "Transporte_interior_viajeros.xlsx": ("domestic-passenger-transport","domestic_passenger_km","COUNTRY"),
}
AREA_CODES = {
 "Andalucía":"ES-AN","Aragón":"ES-AR","Principado de Asturias":"ES-AS","Asturias":"ES-AS",
 "Illes Balears":"ES-IB","Islas Baleares":"ES-IB","Canarias":"ES-CN","Cantabria":"ES-CB",
 "Castilla-La Mancha":"ES-CM","Castilla y León":"ES-CL","Cataluña":"ES-CT","Comunitat Valenciana":"ES-VC",
 "Comunidad Valenciana":"ES-VC","Extremadura":"ES-EX","Galicia":"ES-GA","Comunidad de Madrid":"ES-MD",
 "Madrid":"ES-MD","Región de Murcia":"ES-MC","Murcia":"ES-MC","Comunidad Foral de Navarra":"ES-NC",
 "Navarra":"ES-NC","País Vasco":"ES-PV","La Rioja":"ES-RI","Ceuta":"ES-CE","Melilla":"ES-ML",
}
def col_index(ref):
    m=re.match(r"[A-Z]+",ref or "")
    n=0
    if m:
      for c in m.group(): n=n*26+ord(c)-64
    return n-1
def read_rows(path):
  with zipfile.ZipFile(path) as z:
    names=set(z.namelist()); shared=[]
    if "xl/sharedStrings.xml" in names:
      root=ET.fromstring(z.read("xl/sharedStrings.xml"))
      shared=["".join(t.text or "" for t in si.findall(".//m:t",NS)) for si in root.findall("m:si",NS)]
    wb=ET.fromstring(z.read("xl/workbook.xml"))
    relroot=ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    rels={r.attrib["Id"]:r.attrib["Target"] for r in relroot}
    sheet=next(s for s in wb.findall("m:sheets/m:sheet",NS) if s.attrib["name"]=="Datos")
    target=rels[sheet.attrib["{"+NS["r"]+"}id"]]
    sp=target.lstrip("/") if target.startswith("/") else "xl/"+target
    root=ET.fromstring(z.read(sp)); out=[]
    for row in root.findall("m:sheetData/m:row",NS):
      vals={}
      for c in row.findall("m:c",NS):
        idx=col_index(c.attrib.get("r","")); typ=c.attrib.get("t"); v=c.find("m:v",NS)
        value=v.text if v is not None else None
        if typ=="s" and value is not None: value=shared[int(value)]
        elif typ=="inlineStr": value="".join(t.text or "" for t in c.findall(".//m:t",NS))
        vals[idx]=value
      if vals: out.append([vals.get(i) for i in range(max(vals)+1)])
    return out
def numeric(value):
  if value is None or str(value).strip()=="": raise ValueError("empty numeric value")
  return float(str(value).replace(",",".").replace(" ",""))
def main():
  records=[]; failures=[]
  for filename,(dataset,code,geo) in FILES.items():
    path=DATA_DIR/filename
    try:
      digest=hashlib.sha256(path.read_bytes()).hexdigest()
      rows=read_rows(path)
      headers=[str(x).strip() if x is not None else "" for x in rows[0]]
      for line,row in enumerate(rows[1:],start=2):
        data={h:(row[i] if i<len(row) else None) for i,h in enumerate(headers) if h}
        if not any(v not in (None,"") for v in data.values()): continue
        if data.get("Valor") in (None, ""): continue
        year_field="Año de inspección" if "Año de inspección" in data else "Año"
        year=int(float(str(data[year_field]).strip()))
        record_geo=geo
        if geo=="AUTONOMOUS_COMMUNITY":
          area=str(data.get("Territorio","")).strip()
          if area=="Ceuta y Melilla":
            area_code="ES-CE-ME"; area_name=area; record_geo="NON_ADMINISTRATIVE_AGGREGATE"
          else:
            area_code=AREA_CODES.get(area)
            if not area_code: raise ValueError(f"unmapped territory '{area}' at row {line}")
            area_name=area
        else:
          area_code="ES"; area_name="España"
        if dataset=="pavement-deterioration": dims={"severity":str(data["Indicador"]).strip()}
        elif dataset=="road-danger-index": dims={"network_scope":str(data["Ámbito de red"]).strip()}
        elif dataset=="network-length-ownership": dims={"ownership":str(data["Titularidad"]).strip()}
        elif dataset=="road-safety-outcomes": dims={"victim_indicator":str(data["Indicador"]).strip()}
        elif dataset=="investment-needs": dims={"series":str(data["Serie"]).strip(),"publication_year":int(float(str(data["Año de publicación"])))}
        elif dataset=="high-capacity-network": dims={}
        elif dataset=="traffic-by-road-type": dims={"road_type":str(data["Tipo de carretera"]).strip()}
        else: dims={"mode":str(data["Modo de transporte"]).strip()}
        value=numeric(data["Valor"]); unit=str(data["Unidad"]).strip()
        locator=str(data.get("Localizador en la fuente") or "")
        records.append({"datasetId":dataset,"indicatorCode":code,"geographicLevel":record_geo,"areaCode":area_code,"areaName":area_name,"periodYear":year,"value":value,"unit":unit,"dimensions":dims,"sourceRowReference":locator or f"Datos!row:{line}","sourceSha256":digest,"parserVersion":PARSER_VERSION})
    except Exception as exc: failures.append({"file":filename,"error":str(exc)})
  print(json.dumps({"parserVersion":PARSER_VERSION,"records":records,"failures":failures},ensure_ascii=False))
  return 1 if failures else 0
if __name__=="__main__": sys.exit(main())
