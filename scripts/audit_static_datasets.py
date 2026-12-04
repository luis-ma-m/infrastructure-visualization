#!/usr/bin/env python3
"""Read-only structural audit for the eight committed Spanish XLSX datasets.

Uses only the Python standard library. It does not modify source workbooks or
assume column meanings; it reports sheet names, dimensions, headers and samples.
"""
from __future__ import annotations

import json
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "database/migrations/static_data/ES"
FILES = [
    "Deterioro_pavimento_gravedad_territorial.xlsx",
    "Indice_peligrosidad_RCE.xlsx",
    "Longitud_red_por_titularidad.xlsx",
    "Mortalidad_lesiones_graves_Espana.xlsx",
    "Necesidades_inversion_campanas_historicas.xlsx",
    "Red_gran_capacidad_por_comunidad.xlsx",
    "Trafico_por_tipo_de_carretera.xlsx",
    "Transporte_interior_viajeros.xlsx",
]
NS = {
    "main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "rel": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "pkg": "http://schemas.openxmlformats.org/package/2006/relationships",
}


def column_index(cell_ref: str) -> int:
    letters = re.match(r"[A-Z]+", cell_ref or "")
    if not letters:
        return 0
    value = 0
    for char in letters.group(0):
        value = value * 26 + ord(char) - 64
    return value - 1


def inspect(path: Path) -> dict:
    with zipfile.ZipFile(path) as archive:
        names = set(archive.namelist())
        shared = []
        if "xl/sharedStrings.xml" in names:
            root = ET.fromstring(archive.read("xl/sharedStrings.xml"))
            for item in root.findall("main:si", NS):
                shared.append("".join(node.text or "" for node in item.findall(".//main:t", NS)))

        workbook = ET.fromstring(archive.read("xl/workbook.xml"))
        rels_root = ET.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
        rels = {rel.attrib["Id"]: rel.attrib["Target"] for rel in rels_root}
        sheets = []
        description_rows = []
        for sheet in workbook.findall("main:sheets/main:sheet", NS):
            target = rels[sheet.attrib[f"{{{NS['rel']}}}id"]]
            worksheet_path = target.lstrip("/") if target.startswith("/") else "xl/" + target
            root = ET.fromstring(archive.read(worksheet_path))
            dimension = root.find("main:dimension", NS)
            rows = []
            for row in root.findall("main:sheetData/main:row", NS):
                values = {}
                for cell in row.findall("main:c", NS):
                    ref = cell.attrib.get("r", "")
                    kind = cell.attrib.get("t")
                    value_node = cell.find("main:v", NS)
                    value = value_node.text if value_node is not None else None
                    if kind == "s" and value is not None:
                        value = shared[int(value)]
                    elif kind == "inlineStr":
                        value = "".join(node.text or "" for node in cell.findall(".//main:t", NS))
                    elif kind == "b" and value is not None:
                        value = value == "1"
                    values[column_index(ref)] = value
                if values:
                    rows.append(values)
            width = max((max(row) for row in rows if row), default=-1) + 1
            header = [rows[0].get(i) for i in range(width)] if rows else []
            samples = []
            for row in rows[1:4]:
                samples.append([row.get(i) for i in range(width)])
            if sheet.attrib["name"].strip().lower() in {"descripción", "descripcion"}:
                description_rows = [[row.get(i) for i in range(width)] for row in rows]
            sheets.append({
                "name": sheet.attrib["name"],
                "dimension": dimension.attrib.get("ref") if dimension is not None else None,
                "rowCountIncludingHeader": len(rows),
                "headers": header,
                "sampleRows": samples,
            })
        return {"file": str(path.relative_to(ROOT)), "sizeBytes": path.stat().st_size, "sheets": sheets, "descriptionRows": description_rows}


def main() -> int:
    reports = []
    failed = []
    for filename in FILES:
        path = DATA_DIR / filename
        if not path.exists():
            failed.append({"file": filename, "error": "file not found"})
            continue
        try:
            reports.append(inspect(path))
        except Exception as exc:  # report one broken workbook without hiding the others
            failed.append({"file": filename, "error": str(exc)})
    output = {"datasetCount": len(reports), "datasets": reports, "failures": failed}
    print(json.dumps(output, ensure_ascii=False, indent=2))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
