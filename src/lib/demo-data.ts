import type { DataSource, RoadEvent } from "./types";

export const sources: DataSource[] = [
  {
    id: "dgt-srti",
    name: "DGT SRTI",
    provider: "Dirección General de Tráfico",
    coverage: "Spain · regional exceptions",
    kind: "Open data",
    categories: ["Accidents", "Roadworks", "Closures", "Hazards"],
    status: "planned",
    description: "Spanish traffic events published through the National Access Point."
  },
  {
    id: "dgt-ettraffic",
    name: "DGT eTraffic",
    provider: "Dirección General de Tráfico",
    coverage: "Spain",
    kind: "Open data",
    categories: ["Traffic events"],
    status: "planned",
    description: "Live traffic situations through the DGT eTraffic service; raw capture and versioned normalization are available, activation remains manual."
  },
  {
    id: "dgt-cameras",
    name: "DGT traffic cameras",
    provider: "Dirección General de Tráfico",
    coverage: "Spain",
    kind: "Open data",
    categories: ["Traffic cameras"],
    status: "planned",
    description: "Camera locations and current JPEG snapshots; catalogue import is manual and image history is not retained."
  },
  {
    id: "osm",
    name: "OpenStreetMap",
    provider: "OpenStreetMap contributors",
    coverage: "Global",
    kind: "Open data",
    categories: ["Road network", "Road segments"],
    status: "planned",
    description: "Baseline road geometry. ODbL attribution and obligations apply."
  },
  {
    id: "open-meteo",
    name: "Open-Meteo",
    provider: "Open-Meteo",
    coverage: "Global",
    kind: "Free API",
    categories: ["Historical weather"],
    status: "planned",
    description: "Weather enrichment, not direct evidence of road-surface deterioration."
  },
  {
    id: "sct",
    name: "SCT",
    provider: "Servei Català de Trànsit",
    coverage: "Catalonia",
    kind: "Open data",
    categories: ["Traffic events"],
    status: "planned",
    description: "Regional provider to complement DGT coverage."
  },
  {
    id: "trafikoa",
    name: "Trafikoa",
    provider: "Basque Government",
    coverage: "Basque Country",
    kind: "Open data",
    categories: ["Traffic events"],
    status: "planned",
    description: "Regional traffic provider to complement DGT coverage."
  }
];

// Explicitly illustrative UI examples. Never presented as live/ingested observations.
export const demoEvents: RoadEvent[] = [
  { id: "demo-001", sourceId: "dgt-srti", category: "ROADWORK", title: "Roadworks · A-7 corridor", description: "Illustrative event for interface preview only.", severity: "Moderate", status: "active", latitude: 36.72, longitude: -4.42, roadName: "A-7", countryCode: "ES", observedAt: "2026-12-01T10:00:00Z", confidence: 1, isDemo: true },
  { id: "demo-002", sourceId: "dgt-srti", category: "ACCIDENT", title: "Traffic incident · A-45", description: "Illustrative event for interface preview only.", severity: "High", status: "active", latitude: 37.02, longitude: -4.55, roadName: "A-45", countryCode: "ES", observedAt: "2026-12-01T09:30:00Z", confidence: 1, isDemo: true },
  { id: "demo-003", sourceId: "open-meteo", category: "WEATHER", title: "Weather observation · Málaga", description: "Illustrative enrichment marker, not a road defect.", severity: "Info", status: "unknown", latitude: 36.73, longitude: -4.42, countryCode: "ES", observedAt: "2026-12-01T08:00:00Z", confidence: 1, isDemo: true },
  { id: "demo-004", sourceId: "dgt-srti", category: "HAZARD", title: "Road hazard · A-92", description: "Illustrative event for interface preview only.", severity: "Low", status: "active", latitude: 37.13, longitude: -4.95, roadName: "A-92", countryCode: "ES", observedAt: "2026-12-01T08:45:00Z", confidence: 1, isDemo: true },
  { id: "demo-005", sourceId: "dgt-srti", category: "ROAD_CLOSURE", title: "Temporary closure · MA-20", description: "Illustrative event for interface preview only.", severity: "High", status: "active", latitude: 36.69, longitude: -4.47, roadName: "MA-20", countryCode: "ES", observedAt: "2026-12-01T07:40:00Z", confidence: 1, isDemo: true }
];
