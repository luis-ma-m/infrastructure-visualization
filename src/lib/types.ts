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
  latitude: number;
  longitude: number;
  roadName?: string;
  countryCode?: string;
  publishedAt?: string;
  observedAt: string;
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
