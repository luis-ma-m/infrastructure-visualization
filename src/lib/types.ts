export type EventCategory =
  | "ACCIDENT"
  | "ROADWORK"
  | "ROAD_CLOSURE"
  | "OBSTRUCTION"
  | "HAZARD"
  | "CONGESTION"
  | "WEATHER"
  | "ROAD_SURFACE"
  | "INFRASTRUCTURE_DEFECT"
  | "UNKNOWN";

export type SourceKind = "Open data" | "Free API" | "Commercial API" | "Restricted access" | "Experimental";

export interface RoadEvent {
  id: string;
  sourceId: string;
  externalId?: string;
  category: EventCategory;
  title: string;
  description: string;
  severity?: string;
  status: "active" | "cleared" | "unknown";
  latitude: number | null;
  longitude: number | null;
  roadName?: string;
  countryCode?: string;
  publishedAt?: string;
  observedAt?: string | null;
  occurredAt?: string | null;
  publishedAt?: string | null;
  sourceUpdatedAt?: string | null;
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
  status: "connected" | "planned" | "restricted" | "experimental";
  lastUpdated?: string;
  description: string;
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
}
