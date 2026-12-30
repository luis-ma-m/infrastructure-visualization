import type { ParseResult, RawRecordForParsing, RawRecordParser } from "./types.ts";

export interface DgtCamera {
  externalId: string;
  roadName: string | null;
  kilometerPoint: number | null;
  direction: string | null;
  latitude: number;
  longitude: number;
  provinceCode: string | null;
  sourceDate: string | null;
  imageUrl: string;
  imageExternalId: string;
  sourceProperties: Record<string, unknown>;
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function numberValue(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (String(value).trim() === "") return null;
  const raw = String(value).trim();
  const normalized = raw.includes(",") && !raw.includes(".") ? raw.replace(",", ".") : raw;
  const number = Number(normalized);
  return Number.isFinite(number) ? number : null;
}

export class DgtCameraCatalogParserV1 implements RawRecordParser<DgtCamera> {
  readonly sourceId = "dgt-cameras";
  readonly parserVersion = "dgt-camera-datex2-v2";

  supports(contentType: string): boolean {
    return /application\/json|text\/json|application\/xml|text\/xml/i.test(contentType);
  }

  async parse(input: RawRecordForParsing): Promise<ParseResult<DgtCamera>> {
    const body = input.payload.toString("utf8");
    let document: unknown;
    if (/xml/i.test(input.contentType) || /^\\s*</.test(body)) {
      if (/<!DOCTYPE|<!ENTITY/i.test(body)) throw new Error("DGT camera XML must not contain DTD or entity declarations");
      const decode = (value: string) => value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
      const readTag = (block: string, name: string) => {
        const expression = new RegExp("<(?:[\\\\w.-]+:)?" + name + "\\\\b[^>]*>([\\\\s\\\\S]*?)<\\\\/(?:[\\\\w.-]+:)?" + name + "\\\\s*>", "i");
        const match = block.match(expression);
        return match ? decode(match[1].replace(/<[^>]+>/g, "").trim()) : null;
      };
      const deviceBlocks = body.match(/<(?:[\\w.-]+:)?device\\b[^>]*>[\\s\\S]*?<\\/(?:[\\w.-]+:)?device\\s*>/gi) || [];
      const cameras = deviceBlocks.filter(block => (readTag(block, "typeOfDevice") || "").toLowerCase() === "camera").map(block => {
        const pointMatch = block.match(/<(?:[\\w.-]+:)?pointCoordinates\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?pointCoordinates\\s*>/i);
        const point = pointMatch ? pointMatch[1] : block;
        const idMatch = block.match(/\\bid="([^"]+)"/i);
        return { id: idMatch ? idMatch[1] : null, latitud: readTag(point, "latitude"), longitud: readTag(point, "longitude"),
          carretera: readTag(block, "roadName"), pk: readTag(block, "kilometerPoint"), provincia: readTag(block, "province"),
          sentido: readTag(block, "tpegDirectionRoad"), fecha: readTag(block, "lastUpdateOfDeviceInformation"), imagen: readTag(block, "deviceUrl") };
      });
      if (!cameras.length) throw new Error("DGT DATEX II document contains zero camera devices");
      document = { camaras: cameras };
    } else {
      try { document = JSON.parse(body); } catch { throw new Error("DGT camera catalogue is not valid JSON"); }
    }
    if (!document || typeof document !== "object" || !Array.isArray((document as { camaras?: unknown }).camaras)) {
      throw new Error("DGT camera catalogue does not contain a camaras array");
    }
    const items = (document as { camaras: unknown[] }).camaras;
    if (items.length === 0) throw new Error("DGT camera catalogue contains zero cameras; refusing to interpret an empty response as a complete catalogue");
    const records: DgtCamera[] = [];
    const rejected: ParseResult<DgtCamera>["rejected"] = [];
    const warnings: ParseResult<DgtCamera>["warnings"] = [];
    const seenIds = new Set<string>();
    for (const [index, item] of items.entries()) {
      if (!item || typeof item !== "object") {
        rejected.push({ code: "INVALID_CAMERA", message: "Camera item is not an object" });
        continue;
      }
      const row = item as Record<string, unknown>;
      const externalId = optionalString(row.id);
      const idNumber = externalId ? Number(externalId) : NaN;
      const latitude = numberValue(row.latitud);
      const longitude = numberValue(row.longitud);
      if (!externalId || !Number.isSafeInteger(idNumber) || idNumber < 2) {
        rejected.push({ code: "INVALID_CAMERA_ID", message: "Camera id must be an integer greater than or equal to 2" });
        continue;
      }
      if (seenIds.has(externalId)) {
        rejected.push({ sourceItemId: externalId, code: "DUPLICATE_CAMERA_ID", message: "Duplicate camera id in the same catalogue capture" });
        continue;
      }
      seenIds.add(externalId);
      if (latitude === null || longitude === null || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
        rejected.push({ sourceItemId: externalId, code: "INVALID_COORDINATES", message: "Camera coordinates are missing or outside latitude/longitude bounds" });
        continue;
      }
      const imageUrl = optionalString(row.imagen) ?? `https://etraffic.dgt.es/camarasEtraffic/${idNumber}.jpg`;
      let image: URL;
      try { image = new URL(imageUrl); } catch {
        rejected.push({ sourceItemId: externalId, code: "INVALID_IMAGE_URL", message: "Camera image URL is invalid" });
        continue;
      }
      const imageMatch = image.pathname.match(/^\/camarasEtraffic\/(\d+)\.jpg$/);
      const imageExternalId = imageMatch ? Number(imageMatch[1]) : NaN;
      if (image.protocol !== "https:" || image.hostname !== "etraffic.dgt.es" || image.username || image.password || image.search || image.hash || !Number.isSafeInteger(imageExternalId) || imageExternalId < 2) {
        rejected.push({ sourceItemId: externalId, code: "UNAPPROVED_IMAGE_URL", message: "Camera image URL is outside the approved DGT host and numeric image path" });
        continue;
      }
      const pk = numberValue(row.pk);
      records.push({
        externalId,
        roadName: optionalString(row.carretera),
        kilometerPoint: pk,
        direction: optionalString(row.sentido),
        latitude,
        longitude,
        provinceCode: optionalString(row.provincia),
        // fecha has no timezone in the supplied catalogue contract; keep the exact text.
        sourceDate: optionalString(row.fecha),
        imageUrl: image.toString(),
        imageExternalId: String(imageExternalId),
        sourceProperties: { ...row, sourceItemIndex: index }
      });
      if (row.fecha && !optionalString(row.fecha)) {
        warnings.push({ sourceItemId: externalId, code: "INVALID_SOURCE_DATE", message: "Camera source date was not a non-empty string" });
      }
    }
    return { records, rejected, warnings, sourceItemCount: items.length };
  }
}
