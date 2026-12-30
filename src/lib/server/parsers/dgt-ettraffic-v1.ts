import type { ParseResult, RawRecordForParsing, RawRecordParser } from "./types.ts";

type Geometry = {
  type: "Point" | "MultiPoint" | "LineString" | "MultiLineString";
  coordinates: unknown;
};

export interface DgtEtrafficEvent {
  externalId: string;
  situationId: string | null;
  category: "ACCIDENT" | "ROADWORK" | "ROAD_CLOSURE" | "OBSTRUCTION" | "HAZARD" | "CONGESTION" | "WEATHER" | "UNKNOWN";
  title: string;
  description: string | null;
  status: "ACTIVE" | "CLEARED" | "PLANNED" | "UNKNOWN";
  geometry: Geometry | null;
  roadName: string | null;
  province: string | null;
  municipality: string | null;
  sourceStartTime: string | null;
  provenance: Record<string, unknown>;
}

function decodePayload(payload: Buffer): string {
  const encoded = payload.toString("utf8").replace(/\s/g, "");
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error("DGT eTraffic payload is not valid Base64 text");
  }
  if (encoded.length % 4 !== 0) throw new Error("DGT eTraffic payload is not canonical Base64");
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.toString("base64") !== encoded) {
    throw new Error("DGT eTraffic payload is not canonical Base64");
  }
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= 0x66;
  return bytes.toString("utf8");
}

function isPosition(value: unknown): value is number[] {
  return Array.isArray(value) && value.length >= 2 &&
    typeof value[0] === "number" && Number.isFinite(value[0]) &&
    typeof value[1] === "number" && Number.isFinite(value[1]) &&
    value[0] >= -180 && value[0] <= 180 && value[1] >= -90 && value[1] <= 90 &&
    value.slice(2).every((coordinate) => typeof coordinate === "number" && Number.isFinite(coordinate));
}

function validCoordinates(type: Geometry["type"], coordinates: unknown): boolean {
  if (type === "Point") return isPosition(coordinates);
  if (!Array.isArray(coordinates) || coordinates.length === 0) return false;
  if (type === "MultiPoint") return coordinates.every(isPosition);
  if (type === "LineString") return coordinates.length >= 2 && coordinates.every(isPosition);
  return coordinates.every((line) => Array.isArray(line) && line.length >= 2 && line.every(isPosition));
}

function parseGeometry(value: unknown): Geometry | null {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try { parsed = JSON.parse(value); } catch { return null; }
  }
  if (!parsed || typeof parsed !== "object") return null;
  const geometry = parsed as { type?: unknown; coordinates?: unknown };
  const supported = ["Point", "MultiPoint", "LineString", "MultiLineString"];
  if (typeof geometry.type !== "string" || !supported.includes(geometry.type)) return null;
  const typed = geometry as Geometry;
  return validCoordinates(typed.type, typed.coordinates)
    ? { type: typed.type, coordinates: typed.coordinates }
    : null;
}

function normalizeLabel(value: unknown): string {
  return typeof value === "string"
    ? value.trim().toLocaleLowerCase("es-ES").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    : "";
}

function classify(cause: unknown, subcause: unknown): DgtEtrafficEvent["category"] {
  const normalizedCause = normalizeLabel(cause);
  const normalizedSubcause = normalizeLabel(subcause);
  const labels = [normalizedCause, normalizedSubcause].filter(Boolean);
  const combined = labels.join(" ");

  // Explicit high-level incident types always take precedence.
  if (normalizedCause.includes("accidente")) return "ACCIDENT";
  if (normalizedCause.includes("obra") || normalizedCause.includes("trabajo")) return "ROADWORK";
  if (normalizedCause.includes("meteorolog") || normalizedCause.includes("climat")) return "WEATHER";

  // Restrictions, closures and interrupted circulation are road closures even
  // when the DGT parent cause is generic and the detail is in the subcause.
  if (/(corte|cierre|cerrad|restriccion|prohibicion|circulacion interrumpida|via cortada)/.test(combined)) {
    return "ROAD_CLOSURE";
  }

  // Stopped/broken vehicles and physical obstructions are traffic obstructions,
  // not infrastructure defects. Preserve the exact DGT labels in provenance.
  if (/(vehiculo detenido|vehiculo averiado|vehiculo inmovilizado|averia de vehiculo|obstaculo|objeto en calzada|animal en calzada|carga (caida|perdida)|derrame|escombros)/.test(combined)) {
    return "OBSTRUCTION";
  }

  if (/(peligro|desprendimiento|derrumbe|deslizamiento|calzada deslizante)/.test(combined)) {
    return "HAZARD";
  }
  return "UNKNOWN";
}

function asString(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function mapStatus(value: unknown): DgtEtrafficEvent["status"] {
  const status = normalizeLabel(value);
  if (["active", "activa", "activo", "en curso", "abierta", "abierto"].includes(status)) return "ACTIVE";
  if (["cleared", "resuelta", "resuelto", "finalizada", "finalizado", "cerrada", "cerrado", "inactiva", "inactivo"].includes(status)) return "CLEARED";
  if (["planned", "prevista", "previsto", "programada", "programado"].includes(status)) return "PLANNED";
  return "UNKNOWN";
}

const STRING_FIELDS = [
  "id", "situationId", "causa", "subcausa", "estado", "fechaInicio",
  "carretera", "tipoVialidad", "subtipoVialidad", "provinciaIni", "municipioIni",
  "provinciaFin", "municipioFin"
] as const;

export class DgtEtrafficParserV1 implements RawRecordParser<DgtEtrafficEvent> {
  readonly sourceId = "dgt-ettraffic";
  readonly parserVersion = "dgt-ettraffic-json-v4";

  supports(contentType: string): boolean {
    return /text\/plain|application\/json|octet-stream/i.test(contentType);
  }

  async parse(input: RawRecordForParsing): Promise<ParseResult<DgtEtrafficEvent>> {
    const decoded = decodePayload(input.payload);
    let document: unknown;
    try { document = JSON.parse(decoded); } catch { throw new Error("Decoded DGT eTraffic response is not valid JSON"); }
    if (!document || typeof document !== "object" || !Array.isArray((document as { situationsRecords?: unknown }).situationsRecords)) {
      throw new Error("DGT eTraffic document does not contain a situationsRecords array");
    }

    const items = (document as { situationsRecords: unknown[] }).situationsRecords;
    const records: DgtEtrafficEvent[] = [];
    const rejected: ParseResult<DgtEtrafficEvent>["rejected"] = [];
    const warnings: ParseResult<DgtEtrafficEvent>["warnings"] = [];
    const seenIds = new Set<string>();
    if (items.length === 0) {
      warnings.push({ code: "EMPTY_SITUATIONS_RECORDS", message: "Provider returned a valid document with no situation records" });
    }

    for (const [index, item] of items.entries()) {
      if (!item || typeof item !== "object") {
        rejected.push({ code: "INVALID_ITEM", message: "Record is not an object" });
        continue;
      }
      const row = item as Record<string, unknown>;
      for (const field of STRING_FIELDS) {
        if (row[field] != null && typeof row[field] !== "string") {
          warnings.push({
            sourceItemId: typeof row.id === "string" ? row.id : undefined,
            code: "INVALID_FIELD_TYPE",
            message: `Field ${field} must be a string; received ${Array.isArray(row[field]) ? "array" : typeof row[field]}`
          });
        }
      }
      const externalId = asString(row.id);
      if (!externalId) {
        rejected.push({ code: "MISSING_EXTERNAL_ID", message: "Record has no stable DGT id" });
        continue;
      }
      if (seenIds.has(externalId)) {
        rejected.push({ sourceItemId: externalId, code: "DUPLICATE_EXTERNAL_ID", message: "Duplicate DGT id in the same capture" });
        continue;
      }
      seenIds.add(externalId);
      const geometry = parseGeometry(row.geometria);
      if (row.geometria != null && !geometry) {
        warnings.push({ sourceItemId: externalId, code: "INVALID_OR_UNSUPPORTED_GEOMETRY", message: "Geometry was retained in provenance but not promoted to PostGIS" });
      } else if (row.geometria == null) {
        warnings.push({ sourceItemId: externalId, code: "MISSING_GEOMETRY", message: "The event was retained without coordinates and must be shown in the unlocated-events list" });
      }
      const cause = asString(row.causa);
      const subcause = asString(row.subcausa);
      const subtype = asString(row.subtipoVialidad);
      const rawStatus = asString(row.estado);
      const status = mapStatus(rawStatus);
      if (rawStatus !== null && status === "UNKNOWN") {
        warnings.push({ sourceItemId: externalId, code: "UNMAPPED_STATUS", message: "Provider status retained without canonical status mapping" });
      }
      const category = classify(cause, subcause);
      if (subcause !== null && category === "UNKNOWN") {
        warnings.push({ sourceItemId: externalId, code: "UNMAPPED_SUBCLASSIFICATION", message: "Subcause retained in provenance; no canonical subcause mapping is configured" });
      }
      if (category === "UNKNOWN") {
        warnings.push({ sourceItemId: externalId, code: "UNMAPPED_CLASSIFICATION", message: "Provider classification retained without canonical category mapping" });
      }
      records.push({
        externalId,
        situationId: asString(row.situationId),
        category,
        title: [cause, subcause].filter(Boolean).join(" · ") || "DGT traffic situation",
        description: [asString(row.carretera), asString(row.subtipoVialidad), asString(row.provinciaIni), asString(row.municipioIni)].filter(Boolean).join(" · ") || null,
        status,
        geometry,
        roadName: asString(row.carretera),
        province: asString(row.provinciaIni),
        municipality: asString(row.municipioIni),
        // fechaInicio is timezone-naive in the observed feed; preserve it verbatim.
        sourceStartTime: asString(row.fechaInicio),
        provenance: {
          provider: "DGT eTraffic",
          sourceItemIndex: index,
          situationId: asString(row.situationId),
          cause,
          subcause,
          roadType: asString(row.tipoVialidad),
          roadSubtype: subtype,
          caracter: asString(row.caracter),
          serviceLevel: row.nivelServicio ?? null,
          sourceStatus: rawStatus,
          sourceStartTime: asString(row.fechaInicio),
          sourceDirection: row.sentido ?? null,
          orientation: row.orientacion ?? null,
          toward: row.hacia ?? null,
          carriageway: row.carriageway ?? null,
          lanes: row.carril ?? null,
          pkStart: row.pkIni ?? null,
          pkEnd: row.pkFin ?? null,
          provinceStart: row.provinciaIni ?? null,
          municipalityStart: row.municipioIni ?? null,
          provinceEnd: row.provinciaFin ?? null,
          municipalityEnd: row.municipioFin ?? null,
          sourceGeometry: row.geometria ?? null
        }
      });
    }
    return { records, rejected, warnings, sourceItemCount: items.length };
  }
}
