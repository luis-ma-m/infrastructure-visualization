export type EventCategory =
  | "ACCIDENT" | "ROADWORK" | "ROAD_CLOSURE" | "OBSTRUCTION" | "HAZARD"
  | "CONGESTION" | "WEATHER" | "ROAD_SURFACE" | "INFRASTRUCTURE_DEFECT" | "UNKNOWN";

export type SourceKind = "Open data" | "Free API" | "Commercial API" | "Restricted access" | "Experimental";
export type SourceStatus = "connected" | "planned" | "restricted" | "experimental" | "degraded";

export interface RoadEvent {
  id: string;
  sourceId: string;
  sourceName?: string;
  provider?: string;
  externalId?: string;
  category: EventCategory;
  title: string;
  description: string;
  severity?: string;
  status: "active" | "cleared" | "planned" | "unknown";
  latitude: number | null;
  longitude: number | null;
  geometry?: { type: string; coordinates: unknown } | null;
  roadName?: string;
  countryCode?: string;
  occurredAt?: string | null;
  publishedAt?: string | null;
  sourceUpdatedAt?: string | null;
  observedAt?: string | null;
  expectedEndAt?: string | null;
  ingestedAt?: string;
  fetchedAt?: string;
  rawRecordId?: string;
  contentHash?: string;
  parserVersion?: string;
  processingStatus?: "PENDING" | "PROCESSED" | "FAILED" | "IGNORED";
  provenance?: Record<string, unknown>;
  confidence?: number;
  isDemo: boolean;
}

export interface DataSource {
  id: string;
  name: string;
  provider: string;
  coverage: string;
  kind: SourceKind;
  categories: string[];
  status: SourceStatus;
  lastUpdated?: string;
  lastError?: string | null;
  description: string;
}

export interface RoadSegmentFeatureCollection {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature";
    id: string;
    geometry: { type: "LineString"; coordinates: number[][] } | { type: "MultiLineString"; coordinates: number[][][] };
    properties: {
      sourceId?: string;
      externalId?: string;
      roadName?: string | null;
      roadReference?: string | null;
      roadClass?: string | null;
      surfaceType?: string | null;
      countryCode?: string;
      lengthMeters?: number | null;
    };
  }>;
  count?: number;
  truncated?: boolean;
}

export interface TrafficCamera {
  externalId: string;
  roadName: string | null;
  kilometerPoint: number | null;
  direction: string | null;
  latitude: number;
  longitude: number;
  provinceCode: string | null;
  sourceDate: string | null;
  imageUrl: string;
  catalogPresenceStatus?: "UNKNOWN" | "PRESENT" | "NOT_SEEN";
  lastSeenInCatalogAt?: string | null;
  lastCatalogProcessedAt?: string | null;
  imageStatus?: "UNKNOWN" | "AVAILABLE" | "UNAVAILABLE" | "ERROR";
  imageCheckedAt?: string | null;
  imageFetchedAt?: string | null;
  imageLastModified?: string | null;
  imageAgeSeconds?: number | null;
  imageError?: string | null;
}
