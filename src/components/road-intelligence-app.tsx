"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import {
  Activity, AlertTriangle, BarChart3, Camera, CheckCircle2, ChevronDown, CircleDot,
  Clock3, CloudRain, Database, Filter, Layers3, LocateFixed, Map as MapIcon,
  Menu, RadioTower, Search, Settings2, ShieldAlert, Signal, X
} from "lucide-react";
import { sources } from "@/lib/demo-data";
import type { DataSource, RoadEvent, RoadSegmentFeatureCollection, SourceKind, SourceStatus, TrafficCamera } from "@/lib/types";
import { SpainIndicatorsPanel } from "./spain-indicators-panel";

const RoadMap = dynamic(() => import("./road-map").then((m) => m.RoadMap), {
  ssr: false,
  loading: () => <div className="map-loading">Initialising global map…</div>
});

const categoryLabels: Record<string, string> = {
  ACCIDENT: "Accidents", ROADWORK: "Roadworks", ROAD_CLOSURE: "Closures",
  OBSTRUCTION: "Obstructions", HAZARD: "Hazards", CONGESTION: "Congestion",
  WEATHER: "Weather", ROAD_SURFACE: "Road surface",
  INFRASTRUCTURE_DEFECT: "Infrastructure defects", UNKNOWN: "Unclassified"
};

const navItems = [
  { id: "map", label: "Map", icon: MapIcon },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
  { id: "spain-data", label: "Spain data", icon: BarChart3 },
  { id: "sources", label: "Sources", icon: Database },
  { id: "settings", label: "Settings", icon: Settings2 }
] as const;


const emptyRoadSegments: RoadSegmentFeatureCollection = { type: "FeatureCollection", features: [] };
type TerritorialIndicators = {
  type: "FeatureCollection";
  features: Array<{
    type: "Feature"; id?: string; geometry: unknown;
    properties: { areaCode: string; areaName: string; value: number; normalizedValue?: number | null; unit?: string | null; year?: number; dimensions?: Record<string, unknown> };
  }>;
};
const emptyTerritorialIndicators: TerritorialIndicators = { type: "FeatureCollection", features: [] };
const territorialIndicatorCodes: Record<string, string> = { "pavement-deterioration": "pavement_deterioration_share", "high-capacity-network": "high_capacity_network_length" };

function mapApiEvent(row: Record<string, unknown>): RoadEvent {
  const rawStatus = String(row.status ?? "UNKNOWN").toUpperCase();
  const status = rawStatus === "ACTIVE" ? "active" : rawStatus === "CLEARED" ? "cleared" : "unknown";
  const category = String(row.category ?? "UNKNOWN").toUpperCase() as RoadEvent["category"];
  return {
    id: String(row.id),
    sourceId: String(row.sourceId),
    externalId: typeof row.externalId === "string" ? row.externalId : undefined,
    category,
    title: typeof row.title === "string" && row.title ? row.title : categoryLabels[category] ?? category,
    description: typeof row.description === "string" ? row.description : "",
    severity: typeof row.severity === "string" ? row.severity : undefined,
    status,
    latitude: typeof row.latitude === "number" ? row.latitude : null,
    longitude: typeof row.longitude === "number" ? row.longitude : null,
    geometry: row.geometry && typeof row.geometry === "object" ? row.geometry as { type: string; coordinates: unknown } : null,
    roadName: typeof row.roadName === "string" ? row.roadName : undefined,
    countryCode: typeof row.countryCode === "string" ? row.countryCode : undefined,
    occurredAt: typeof row.occurredAt === "string" ? row.occurredAt : null,
    publishedAt: typeof row.publishedAt === "string" ? row.publishedAt : null,
    observedAt: typeof row.observedAt === "string" ? row.observedAt : null,
    sourceUpdatedAt: typeof row.sourceUpdatedAt === "string" ? row.sourceUpdatedAt : null,
    expectedEndAt: typeof row.expectedEndAt === "string" ? row.expectedEndAt : null,
    ingestedAt: typeof row.ingestedAt === "string" ? row.ingestedAt : undefined,
    fetchedAt: typeof row.fetchedAt === "string" ? row.fetchedAt : undefined,
    rawRecordId: typeof row.rawRecordId === "string" ? row.rawRecordId : undefined,
    contentHash: typeof row.contentHash === "string" ? row.contentHash : undefined,
    parserVersion: typeof row.parserVersion === "string" ? row.parserVersion : undefined,
    processingStatus: typeof row.processingStatus === "string" ? row.processingStatus as RoadEvent["processingStatus"] : undefined,
    provenance: row.provenance && typeof row.provenance === "object" ? row.provenance as Record<string, unknown> : undefined,
    confidence: typeof row.confidence === "number" ? row.confidence : undefined,
    isDemo: false
  };
}

function mapSource(row: Record<string, unknown>): DataSource {
  const accessKind = String(row.accessKind ?? "EXPERIMENTAL");
  const kindMap: Record<string, SourceKind> = {
    OPEN_DATA: "Open data", FREE_API: "Free API", COMMERCIAL_API: "Commercial API",
    RESTRICTED_ACCESS: "Restricted access", EXPERIMENTAL: "Experimental"
  };
  const integrationStatus = String(row.status ?? "PLANNED");
  const statusMap: Record<string, SourceStatus> = {
    ACTIVE: "connected", DEGRADED: "degraded", RESTRICTED: "restricted",
    EXPERIMENTAL: "experimental", PLANNED: "planned", DISABLED: "planned"
  };
  const categories = Array.isArray(row.categories) ? row.categories.map(String) : [];
  const coverage = typeof row.coverage === "string" && row.coverage ? row.coverage : "Coverage not specified";
  const format = typeof row.format === "string" ? row.format : "Format not specified";
  const license = typeof row.license === "string" ? row.license : "License not reviewed";
  return {
    id: String(row.id),
    name: String(row.name ?? row.id),
    provider: String(row.provider ?? "Unknown provider"),
    coverage,
    kind: kindMap[accessKind] ?? "Experimental",
    categories,
    status: statusMap[integrationStatus] ?? "planned",
    lastUpdated: typeof row.lastSuccessAt === "string" ? row.lastSuccessAt : undefined,
    lastError: typeof row.lastError === "string" ? row.lastError : null,
    description: `${format} · ${license}`
  };
}


export function RoadIntelligenceApp() {
  const [activeNav, setActiveNav] = useState<(typeof navItems)[number]["id"]>("map");
  const [selected, setSelected] = useState<string | null>(null);
  const [category, setCategory] = useState("ALL");
  const [countryFilter, setCountryFilter] = useState<"ALL" | "ES" | "FR">("ALL");
  const [sourceFilter, setSourceFilter] = useState("ALL");
  const [query, setQuery] = useState("");
  const [showHeatmap, setShowHeatmap] = useState(false);
  const [showRoads, setShowRoads] = useState(true);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [cameras, setCameras] = useState<TrafficCamera[]>([]);
  const [cameraError, setCameraError] = useState(false);
  const [cameraCatalogue, setCameraCatalogue] = useState<{
    latestCaptureAt: string | null;
    latestProcessedCaptureAt: string | null;
    pendingCaptures: number;
    failedCaptures: number;
  } | null>(null);
  const [showCameras, setShowCameras] = useState(true);
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(null);
  const [liveEvents, setLiveEvents] = useState<RoadEvent[]>([]);
  const [roadSegments, setRoadSegments] = useState<RoadSegmentFeatureCollection>(emptyRoadSegments);
  const [dataMode, setDataMode] = useState<"loading" | "database" | "empty" | "unavailable">("loading");
  const [latestProcessedCaptureAt, setLatestProcessedCaptureAt] = useState<string | null>(null);
  const [eventsTruncated, setEventsTruncated] = useState(false);
  const requestRef = useRef<AbortController | null>(null);
  const lastBboxRef = useRef<string | null>(null);
  const lastZoomRef = useRef(4.1);
  const [sourceRegistry, setSourceRegistry] = useState<DataSource[]>([]);
  const [sourceRegistryFailed, setSourceRegistryFailed] = useState(false);
  const [territorialDataset, setTerritorialDataset] = useState("pavement-deterioration");
  const [territorialSeverity, setTerritorialSeverity] = useState("Grave");
  const [territorialIndicators, setTerritorialIndicators] = useState<TerritorialIndicators>(emptyTerritorialIndicators);
  const [showTerritorialIndicators, setShowTerritorialIndicators] = useState(true);
  const [showTerritorialValues, setShowTerritorialValues] = useState(true);
  const [showEvents, setShowEvents] = useState(true);
  const [showFrenchAreas, setShowFrenchAreas] = useState(true);
  const [frenchAreas, setFrenchAreas] = useState<{ type: "FeatureCollection"; features: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: Record<string, unknown> }> }>({ type: "FeatureCollection", features: [] });
  const [frenchCommunes, setFrenchCommunes] = useState<{ type: "FeatureCollection"; features: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: Record<string, unknown> }> }>({ type: "FeatureCollection", features: [] });
  const [frenchRoadSections, setFrenchRoadSections] = useState<{ type: "FeatureCollection"; features: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: Record<string, unknown> }> }>({ type: "FeatureCollection", features: [] });
  const [frenchLayerStatus, setFrenchLayerStatus] = useState<"loading" | "ready" | "empty" | "unavailable">("loading");
  const [territorialError, setTerritorialError] = useState(false);


  const handleViewportChange = useCallback(async (bbox: string, zoom = lastZoomRef.current) => {
    lastBboxRef.current = bbox;
    lastZoomRef.current = zoom;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    const params = new URLSearchParams({ bbox, limit: "500", includeUnlocated: "true" });
    const roadParams = new URLSearchParams({ bbox, limit: "3000" });
    const franceEventsParams = new URLSearchParams({ bbox, limit: "500", includeUnlocated: "true", country: "FR" });
    const franceRoadParams = new URLSearchParams({ bbox, limit: "3000", country: "FR" });
    const franceConditionParams = new URLSearchParams({ bbox, limit: "3000" });
    const franceCommunesParams = new URLSearchParams({ country: "FR", level: "COMMUNE", bbox, limit: "2000" });
    try {
      const [eventsResponse, roadsResponse, franceEventsResponse, franceRoadsResponse, franceConditionsResponse, franceCommunesResponse] = await Promise.all([
        fetch(`/api/v1/events?${params}`, { signal: controller.signal, cache: "no-store" }),
        fetch(`/api/v1/road-segments?${roadParams}`, { signal: controller.signal, cache: "no-store" }),
        fetch(`/api/v1/events?${franceEventsParams}`, { signal: controller.signal, cache: "no-store" }),
        fetch(`/api/v1/road-segments?${franceRoadParams}`, { signal: controller.signal, cache: "no-store" }),
        fetch(`/api/v1/fr/road-section-conditions?${franceConditionParams}`, { signal: controller.signal, cache: "no-store" }),
        zoom >= 9 ? fetch(`/api/v1/fr/administrative-areas?${franceCommunesParams}`, { signal: controller.signal, cache: "no-store" }) : Promise.resolve(null)
      ]);
      if (!eventsResponse.ok) throw new Error("Road events API unavailable");
      const payload = await eventsResponse.json() as {
        data?: Record<string, unknown>[];
        pagination?: { total?: number; hasMore?: boolean };
        dataStatus?: { latestProcessedCaptureAt?: string | null };
      };
      if (controller.signal.aborted) return;
      const nextEvents = (payload.data ?? []).map(mapApiEvent);
      const francePayload = franceEventsResponse.ok ? await franceEventsResponse.json() as { data?: Record<string, unknown>[]; pagination?: { hasMore?: boolean }; dataStatus?: { latestProcessedCaptureAt?: string | null } } : null;
      const mergedEvents = [...nextEvents.filter((event) => event.countryCode !== "FR"), ...((francePayload?.data ?? []).map(mapApiEvent))];
      const uniqueEvents = Array.from(new Map(mergedEvents.map((event) => [event.id, event])).values());
      setLiveEvents(uniqueEvents);
      setEventsTruncated(Boolean(payload.pagination?.hasMore || francePayload?.pagination?.hasMore));
      const latestFranceCapture = francePayload?.dataStatus?.latestProcessedCaptureAt ?? null;
      const latestGlobalCapture = payload.dataStatus?.latestProcessedCaptureAt ?? null;
      setLatestProcessedCaptureAt(latestFranceCapture && (!latestGlobalCapture || latestFranceCapture > latestGlobalCapture) ? latestFranceCapture : latestGlobalCapture);
      setDataMode(uniqueEvents.length ? "database" : "empty");
      const roadPayload = roadsResponse.ok ? await roadsResponse.json() as RoadSegmentFeatureCollection : emptyRoadSegments;
      const franceRoadPayload = franceRoadsResponse.ok ? await franceRoadsResponse.json() as RoadSegmentFeatureCollection : emptyRoadSegments;
      const allRoads = [...roadPayload.features.filter((feature) => feature.properties.countryCode !== "FR"), ...franceRoadPayload.features];
      setRoadSegments({ type: "FeatureCollection", features: allRoads, count: allRoads.length, truncated: Boolean(roadPayload.truncated || franceRoadPayload.truncated) });
      if (zoom >= 9 && franceCommunesResponse?.ok) {
        const communesPayload = await franceCommunesResponse.json() as { type: "FeatureCollection"; features?: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: Record<string, unknown> }> };
        setFrenchCommunes({ type: "FeatureCollection", features: communesPayload.features ?? [] });
      } else {
        setFrenchCommunes({ type: "FeatureCollection", features: [] });
      }
      if (franceConditionsResponse.ok) {
        const conditionPayload = await franceConditionsResponse.json() as { type: "FeatureCollection"; features?: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: Record<string, unknown> }> };
        setFrenchRoadSections({ type: "FeatureCollection", features: conditionPayload.features ?? [] });
      } else {
        setFrenchRoadSections({ type: "FeatureCollection", features: [] });
      }
    } catch {
      if (!controller.signal.aborted) setDataMode("unavailable");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/sources", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Source registry unavailable");
        return response.json() as Promise<{ data?: Record<string, unknown>[] }>;
      })
      .then((payload) => {
        if (!controller.signal.aborted) {
          setSourceRegistry((payload.data ?? []).map(mapSource));
          setSourceRegistryFailed(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setSourceRegistryFailed(true);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const levels = ["REGION", "DEPARTMENT"];
    Promise.all(levels.map(async (level) => {
      const params = new URLSearchParams({ country: "FR", level, limit: level === "REGION" ? "50" : "150" });
      const response = await fetch(`/api/v1/fr/administrative-areas?${params}`, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error("France " + level + " boundaries unavailable");
      return response.json() as Promise<{ type: "FeatureCollection"; features?: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: Record<string, unknown> }> }>;
    }))
      .then((collections) => { if (!controller.signal.aborted) { const features = collections.flatMap((collection) => collection.features ?? []); setFrenchAreas({ type: "FeatureCollection", features }); setFrenchLayerStatus(features.length ? "ready" : "empty"); } })
      .catch(() => { if (!controller.signal.aborted) setFrenchLayerStatus("unavailable"); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const indicatorCode = territorialIndicatorCodes[territorialDataset];
    if (!indicatorCode) return () => controller.abort();
    const params = new URLSearchParams({ datasetId: territorialDataset, indicatorCode });
    if (territorialDataset === "pavement-deterioration") {
      params.set("dimensionKey", "severity");
      params.set("dimensionValue", territorialSeverity);
    }
    fetch("/api/v1/indicators/territories?" + params, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Territorial indicator API unavailable");
        return response.json() as Promise<TerritorialIndicators>;
      })
      .then((payload) => {
        if (!controller.signal.aborted) { setTerritorialIndicators(payload); setTerritorialError(false); }
      })
      .catch(() => {
        if (!controller.signal.aborted) { setTerritorialIndicators(emptyTerritorialIndicators); setTerritorialError(true); }
      });
    return () => controller.abort();
  }, [territorialDataset, territorialSeverity]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (lastBboxRef.current) void handleViewportChange(lastBboxRef.current, lastZoomRef.current);
    }, 60_000);
    return () => {
      window.clearInterval(interval);
      requestRef.current?.abort();
    };
  }, [handleViewportChange]);

  const refreshCameras = useCallback(async () => {
    try {
      const response = await fetch("/api/v1/cameras?limit=2000", { cache: "no-store" });
      if (!response.ok) throw new Error("Camera API unavailable");
      const result = await response.json() as {
        data: TrafficCamera[];
        catalogue?: {
          latestCaptureAt: string | null;
          latestProcessedCaptureAt: string | null;
          pendingCaptures: number;
          failedCaptures: number;
        };
      };
      setCameras(result.data ?? []);
      setCameraCatalogue(result.catalogue ?? null);
      setCameraError(false);
    } catch {
      setCameraError(true);
    }
  }, []);

  useEffect(() => {
    void refreshCameras();
    const interval = window.setInterval(() => { void refreshCameras(); }, 300_000);
    return () => window.clearInterval(interval);
  }, [refreshCameras]);

  const filteredEvents = useMemo(() => liveEvents.filter((event) => {
    const matchesCountry = countryFilter === "ALL" || event.countryCode === countryFilter;
    const matchesCategory = category === "ALL" || event.category === category;
    const matchesSource = sourceFilter === "ALL" || event.sourceId === sourceFilter;
    const matchesQuery = `${event.title} ${event.roadName ?? ""}`.toLowerCase().includes(query.toLowerCase());
    return matchesCountry && matchesCategory && matchesSource && matchesQuery;
  }), [liveEvents, countryFilter, category, sourceFilter, query]);
  const displayedEvents = useMemo(() => showEvents ? filteredEvents : [], [filteredEvents, showEvents]);
  const displayedRoadSegments = useMemo(() => countryFilter === "ALL" ? roadSegments : { ...roadSegments, features: roadSegments.features.filter((feature) => feature.properties.countryCode === countryFilter), count: roadSegments.features.filter((feature) => feature.properties.countryCode === countryFilter).length }, [roadSegments, countryFilter]);

  const selectedEvent = filteredEvents.find((event) => event.id === selected) ?? null;
  const selectedCamera = cameras.find((camera) => camera.externalId === selectedCameraId) ?? null;

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark"><Activity size={19} /></div>
          <div><strong>ROAD<span>INTEL</span></strong><small>INFRASTRUCTURE OBSERVATORY</small></div>
        </div>
        <div className="topbar-center"><span className="live-dot" /> PLATFORM PREVIEW <span className="topbar-separator">/</span> GLOBAL WORKSPACE</div>
        <div className="topbar-actions"><span className="environment-tag">{dataMode === "loading" ? "LOADING DATA" : dataMode === "database" ? "NORMALIZED DATA" : dataMode === "empty" ? "NO MATCHING DATA" : "DATA UNAVAILABLE"}</span><button className="icon-button mobile-only" aria-label="Toggle navigation" onClick={() => setMobileMenu(!mobileMenu)}><Menu size={18}/></button><div className="avatar">RI</div></div>
      </header>

      <div className="workspace">
        <aside className={`sidebar ${mobileMenu ? "sidebar-open" : ""}`} aria-label="Workspace navigation and filters">
          <div className="sidebar-mobile-head">
            <span className="sidebar-kicker">WORKSPACE CONTROLS</span>
            <button className="icon-button" aria-label="Close filters" onClick={() => setMobileMenu(false)}><X size={19}/></button>
          </div>
          <div className="workspace-label">WORKSPACE</div>
          <div className="workspace-select"><div className="workspace-symbol">G</div><div><strong>Global network</strong><small>All territories</small></div><ChevronDown size={15}/></div>
          <div className="nav-label">OBSERVATORY</div>
          <nav aria-label="Main navigation">{navItems.map(({id, label, icon: Icon}) => <button key={id} onClick={() => {setActiveNav(id); setMobileMenu(false);}} className={activeNav === id ? "nav-item active" : "nav-item"} aria-current={activeNav === id ? "page" : undefined}><Icon size={18}/>{label}{id === "sources" && <span className="nav-count">{sourceRegistry.length || "—"}</span>}</button>)}</nav>

          <div className="sidebar-divider"/>
          {activeNav === "map" && <>
            <div className="filter-heading"><span>MAP FILTERS</span><Filter size={15}/></div>
            <label className="field-label" htmlFor="event-search">Search events</label>
            <div className="search-field"><Search size={16}/><input id="event-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Road, location, event…" /></div>
            <label className="field-label" htmlFor="category-filter">Category</label>
            <select id="category-filter" value={category} onChange={(e) => setCategory(e.target.value)}><option value="ALL">All categories</option>{Object.entries(categoryLabels).map(([key,value]) => <option value={key} key={key}>{value}</option>)}</select>
            <label className="field-label" htmlFor="source-filter">Data source</label>
            <select id="source-filter" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}><option value="ALL">All sources</option>{(sourceRegistry.length ? sourceRegistry : sources).map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}</select>
            {(category !== "ALL" || sourceFilter !== "ALL" || query) && <button className="clear-filters" onClick={() => {setCategory("ALL"); setSourceFilter("ALL"); setQuery("");}}>Clear filters <X size={13}/></button>}
            <div className="map-layer-controls" aria-label="Map layer filters">
              <div className="filter-heading layers-heading"><span>MAP LAYERS</span><Layers3 size={15}/></div>
            <button className={`layer-toggle ${showRoads ? "layer-on" : ""}`} aria-pressed={showRoads} onClick={() => setShowRoads(!showRoads)}><span className="layer-swatch road-swatch"/><span>Road network</span><span className="toggle"><i/></span></button>
            <button className={`layer-toggle ${showHeatmap ? "layer-on" : ""}`} aria-pressed={showHeatmap} onClick={() => setShowHeatmap(!showHeatmap)}><span className="layer-swatch heat-swatch"/><span>Event density</span><span className="toggle"><i/></span></button>
            <button className={`layer-toggle ${showCameras ? "layer-on" : ""}`} aria-pressed={showCameras} onClick={() => setShowCameras(!showCameras)}><span className="layer-swatch camera-swatch"/><span>Traffic cameras</span><span className="toggle"><i/></span></button>
            <div className="coverage-note"><Database size={15}/><span>France boundaries: {frenchLayerStatus === "loading" ? "loading" : frenchLayerStatus === "ready" ? `${frenchAreas.features.length} areas loaded` : frenchLayerStatus === "empty" ? "no imported boundary geometry yet" : "API unavailable"}.</span></div>
            </div>
            <div className="filter-heading layers-heading"><span>SPAIN INDICATORS</span><Layers3 size={15}/></div>
            <label className="field-label" htmlFor="territorial-dataset">Territorial indicator</label>
            <select id="territorial-dataset" value={territorialDataset} onChange={(event) => setTerritorialDataset(event.target.value)}>
              <option value="pavement-deterioration">Pavement deterioration</option>
              <option value="high-capacity-network">High-capacity network length</option>
            </select>
            {territorialDataset === "pavement-deterioration" && <>
              <label className="field-label" htmlFor="territorial-severity">Pavement severity</label>
              <select id="territorial-severity" value={territorialSeverity} onChange={(event) => setTerritorialSeverity(event.target.value)}>
                <option value="Grave">Severe</option><option value="Muy grave">Very severe</option><option value="Moderado">Moderate</option><option value="Nulo o leve">None or slight</option>
              </select>
            </>}
            <button className={`layer-toggle ${showTerritorialIndicators ? "layer-on" : ""}`} aria-pressed={showTerritorialIndicators} onClick={() => setShowTerritorialIndicators(!showTerritorialIndicators)}><span className="layer-swatch territory-swatch"/><span>Show CCAA choropleth</span><span className="toggle"><i/></span></button>
            {territorialError && <div className="coverage-note"><Database size={15}/><span>Territorial data unavailable. Static dataset migrations/import may be required.</span></div>}
            <div className="coverage-note camera-note"><Camera size={15}/><span>{cameraError ? "Camera catalogue unavailable." : cameras.length ? `${cameras.length.toLocaleString()} cameras · processed ${cameraCatalogue?.latestProcessedCaptureAt ? new Date(cameraCatalogue.latestProcessedCaptureAt).toLocaleString() : "not yet"}` : "No imported DGT camera catalogue. This is not assumed to be zero cameras."}</span></div>
            <div className="coverage-note"><ShieldAlert size={15}/><span>{dataMode === "unavailable" ? "Database query failed. No demo data is substituted." : dataMode === "empty" ? "No matching normalized events in this viewport. This does not indicate safe roads." : "Only persisted normalized events are displayed; missing provider timestamps remain unknown."}</span></div>
          </>}
          {activeNav !== "map" && activeNav !== "spain-data" && <div className="section-placeholder"><Activity size={21}/><strong>{navItems.find(n => n.id === activeNav)?.label}</strong><span>Tools for the selected workspace.</span></div>}
          <div className="sidebar-bottom"><div className="user-row"><div className="avatar user-avatar">RI</div><div><strong>Platform admin</strong><small>Workspace owner</small></div><ChevronDown size={14}/></div><small>ROAD INTELLIGENCE · v0.1.0</small></div>
        </aside>

        {mobileMenu && <button className="mobile-backdrop" aria-label="Close navigation" onClick={() => setMobileMenu(false)}/>}

        <section className="main-panel">
          <div className="page-heading">
            <div><div className="eyebrow">GEOSPATIAL INTELLIGENCE <span>•</span> WORLDWIDE</div><h1>{activeNav === "map" ? "Road network observatory" : navItems.find(n => n.id === activeNav)?.label}</h1><p>Explore road events, infrastructure context and data coverage across territories.</p></div>
            <div className="heading-actions"><button className="secondary-button"><Clock3 size={15}/> Last 24 hours <ChevronDown size={13}/></button><button className="primary-button" onClick={() => setActiveNav("sources")}><RadioTower size={15}/> Sources status</button></div>
          </div>
          {activeNav !== "map" && <div className="metric-grid">
            <Metric icon={<CircleDot size={17}/>} label="EVENTS IN VIEW" value={filteredEvents.length.toLocaleString()} delta={dataMode === "database" ? (eventsTruncated ? "Viewport results capped" : "Normalized records") : dataMode === "empty" ? "No matching records" : dataMode === "unavailable" ? "API unavailable" : "Loading"} tone="blue"/>
            <Metric icon={<AlertTriangle size={17}/>} label="ACTIVE EVENTS" value={filteredEvents.filter(e=>e.status==="active").length.toLocaleString()} delta={dataMode === "database" ? "Database records" : "No verified active records"} tone="amber"/>
            <Metric icon={<Database size={17}/>} label="REGISTERED SOURCES" value={sourceRegistry.length.toLocaleString()} delta={sourceRegistryFailed ? "Registry unavailable" : `${sourceRegistry.filter(s=>s.status==="connected").length} connected · ${sourceRegistry.filter(s=>s.status==="planned").length} planned`} tone="cyan"/>
            <Metric icon={<Signal size={17}/>} label="DATA FRESHNESS" value={latestProcessedCaptureAt ? formatRelativeTime(latestProcessedCaptureAt) : "—"} delta={latestProcessedCaptureAt ? new Date(latestProcessedCaptureAt).toLocaleString() : "No processed capture"} tone="neutral"/>
          </div>}
          {activeNav === "spain-data" ? <SpainIndicatorsPanel/> : activeNav === "map" ? (<div className="map-workspace">
            <div className="map-card">
              <div className="map-toolbar">
                <div className="map-title"><MapIcon size={17}/><div><strong>Global road intelligence map</strong><small>{filteredEvents.length.toLocaleString()} events in current view · select a marker for details</small></div><span className="map-status">{dataMode === "database" ? "LIVE DATA" : dataMode === "empty" ? "NO MATCH" : dataMode === "unavailable" ? "OFFLINE" : "LOADING"}</span></div>
                <div className="map-legend map-quick-filters"><button type="button" className={`map-filter-chip ${countryFilter === "ALL" ? "active" : ""}`} aria-pressed={countryFilter === "ALL"} onClick={() => setCountryFilter("ALL")}>All countries</button><button type="button" className={`map-filter-chip ${countryFilter === "ES" ? "active" : ""}`} aria-pressed={countryFilter === "ES"} onClick={() => setCountryFilter("ES")}>Spain</button><button type="button" className={`map-filter-chip ${countryFilter === "FR" ? "active" : ""}`} aria-pressed={countryFilter === "FR"} onClick={() => setCountryFilter("FR")}>France</button><button type="button" className={`map-filter-chip ${showEvents ? "active" : ""}`} aria-pressed={showEvents} onClick={() => setShowEvents(!showEvents)}>Events</button><button type="button" className={`map-filter-chip ${showCameras ? "active" : ""}`} aria-pressed={showCameras} onClick={() => setShowCameras(!showCameras)}>Cameras</button><button type="button" className={`map-filter-chip ${showRoads ? "active" : ""}`} aria-pressed={showRoads} onClick={() => setShowRoads(!showRoads)}>Road network</button><button type="button" className={`map-filter-chip ${showFrenchAreas ? "active" : ""}`} aria-pressed={showFrenchAreas} onClick={() => setShowFrenchAreas(!showFrenchAreas)}>France boundaries</button><button type="button" className={`map-filter-chip ${showTerritorialIndicators ? "active" : ""}`} aria-pressed={showTerritorialIndicators} onClick={() => setShowTerritorialIndicators(!showTerritorialIndicators)}>Spain indicators</button><button type="button" className={`map-filter-chip ${showTerritorialValues ? "active" : ""}`} aria-pressed={showTerritorialValues} onClick={() => setShowTerritorialValues(!showTerritorialValues)}>CCAA percentages</button></div><div className="map-legend" aria-label="Visible layers"><span><i className="legend-dot accident"/>Incident</span><span><i className="legend-dot works"/>Roadworks</span><span><i className="legend-dot weather"/>Weather</span><span><i className="legend-dot camera"/>Camera</span></div>
              </div>
              <div className="map-content"><RoadMap events={displayedEvents} territorialIndicators={territorialIndicators} countryFilter={countryFilter} showTerritorialIndicators={showTerritorialIndicators && countryFilter !== "FR"} showTerritorialValues={showTerritorialValues && countryFilter !== "FR"} showFrenchAreas={showFrenchAreas && countryFilter !== "ES"} frenchAreas={{ type: "FeatureCollection", features: [...frenchAreas.features, ...frenchCommunes.features] }} frenchRoadSections={frenchRoadSections} roadSegments={displayedRoadSegments} onViewportChange={handleViewportChange} cameras={cameras} selectedCameraId={selectedCameraId} onSelectCamera={(id) => {setSelectedCameraId(id); setSelected(null);}} showCameras={showCameras && countryFilter !== "FR"} selectedId={selected} onSelect={(id) => {setSelected(id); setSelectedCameraId(null);}} showHeatmap={showHeatmap} showRoads={showRoads}/>{selectedEvent && <div className="event-detail"><button aria-label="Close event details" className="detail-close" onClick={()=>setSelected(null)}><X size={17}/></button><div className={`event-category ${selectedEvent.category.toLowerCase()}`}>{categoryLabels[selectedEvent.category] ?? selectedEvent.category}</div><h3>{selectedEvent.title}</h3><p>{selectedEvent.description || "No description supplied by source."}</p><div className="detail-row"><span>Source</span><strong>{selectedEvent.sourceName ?? sourceRegistry.find(s=>s.id===selectedEvent.sourceId)?.name ?? selectedEvent.sourceId}</strong></div><div className="detail-row"><span>Road</span><strong>{selectedEvent.roadName ?? "Not specified"}</strong></div><div className="detail-row"><span>Status</span><strong>{selectedEvent.status}</strong></div><div className="detail-row"><span>Observed</span><strong>{selectedEvent.observedAt ? new Date(selectedEvent.observedAt).toLocaleString() : "Unknown"}</strong></div><div className="detail-demo">Source provenance · captured {selectedEvent.fetchedAt ? new Date(selectedEvent.fetchedAt).toLocaleString() : "unknown"} · parser {selectedEvent.parserVersion ?? "unknown"}</div></div>}{selectedCamera && <div className="event-detail camera-detail"><button aria-label="Close camera details" className="detail-close" onClick={() => setSelectedCameraId(null)}><X size={17}/></button><div className="event-category">DGT TRAFFIC CAMERA</div><h3>{selectedCamera.roadName ?? `Camera ${selectedCamera.externalId}`}</h3><Image src={selectedCamera.imageUrl} alt={`Current image from DGT camera ${selectedCamera.externalId}`} width={640} height={360} unoptimized onLoad={() => void refreshCameras()} onError={() => void refreshCameras()} style={{width:"100%",height:150,objectFit:"cover",borderRadius:7,background:"#101d2a",margin:"8px 0"}}/><div className="detail-row"><span>Camera ID</span><strong>{selectedCamera.externalId}</strong></div><div className="detail-row"><span>Road / PK</span><strong>{selectedCamera.roadName ?? "—"} · {selectedCamera.kilometerPoint ?? "—"}</strong></div><div className="detail-row"><span>Direction</span><strong>{selectedCamera.direction ?? "Not specified"}</strong></div><div className="detail-row"><span>Province</span><strong>{selectedCamera.provinceCode ?? "Not specified"}</strong></div><div className="detail-row"><span>Image status</span><strong>{selectedCamera.imageStatus ?? "UNKNOWN"}</strong></div><div className="detail-demo">{selectedCamera.imageError ?? "Image requested on selection and cached for 60 seconds."}</div></div>}
              <div className="map-footer"><span><LocateFixed size={14}/> Map extent updates event and French road-section queries</span><span>{filteredEvents.length.toLocaleString()} visible · {roadSegments.features.length.toLocaleString()} road segments · {cameras.length.toLocaleString()} cameras{eventsTruncated ? " · results capped" : ""}</span></div>
            </div>
            </div>
            <section className="map-results" aria-label="Events in current map view">
              <div className="results-heading"><div><span className="eyebrow">CURRENT VIEW</span><h2>Events nearby</h2><p>{filteredEvents.length.toLocaleString()} results in map bounds</p></div><span className="results-count">{filteredEvents.length}</span></div>
              <div className="results-list">{filteredEvents.slice(0,100).map(event => <button className={`result-row ${selected === event.id ? "selected" : ""}`} key={event.id} onClick={() => {setSelected(event.id); setSelectedCameraId(null);}}><span className={`result-marker ${event.category.toLowerCase()}`}/><span className="result-copy"><strong>{event.title}</strong><small>{event.roadName ?? "Road not specified"} · {categoryLabels[event.category] ?? event.category}</small><small>{event.observedAt ? new Date(event.observedAt).toLocaleString() : "Observation time unknown"}</small></span><ChevronDown size={15}/></button>)}
                {filteredEvents.length === 0 && <div className="results-empty"><MapIcon size={22}/><strong>No events in this view</strong><p>Pan or zoom to another area, or clear filters. A blank map does not mean there are no road risks.</p><button className="clear-filters" onClick={() => {setCategory("ALL");setSourceFilter("ALL");setQuery("");}}>Clear filters</button></div>}
              </div>
              {eventsTruncated && <div className="results-footnote">Showing first 100 events. Zoom further to narrow the results.</div>}
            </section>
          </div>) : activeNav === "analytics" ? <AnalyticsPanel/> : activeNav === "sources" ? <ObservabilityPanel/> : <SectionPanel activeNav={activeNav} sources={sourceRegistry} failed={sourceRegistryFailed}/>}
          <div className="bottom-grid"><div className="info-card"><div className="card-title"><Activity size={16}/> <strong>Data integrity principles</strong><span>CORE</span></div><div className="integrity-items"><div><CheckCircle2 size={15}/><span>Source provenance retained</span></div><div><CheckCircle2 size={15}/><span>Events separated from physical defects</span></div><div><CheckCircle2 size={15}/><span>Coverage gaps explicitly represented</span></div></div></div><div className="info-card coverage-card"><div className="card-title"><CloudRain size={16}/> <strong>Coverage overview</strong><span>NOT COMPUTED</span></div><p>Global data coverage will be calculated after source connectors are integrated. An empty map area must never imply that roads are problem-free.</p></div></div>
        </section>
      </div>
    </main>
  );
}


function formatRelativeTime(value: string) {
  const age = Math.max(0, Date.now() - new Date(value).getTime());
  if (!Number.isFinite(age)) return "—";
  if (age < 60_000) return "Just now";
  if (age < 3_600_000) return `${Math.floor(age / 60_000)}m ago`;
  if (age < 86_400_000) return `${Math.floor(age / 3_600_000)}h ago`;
  return `${Math.floor(age / 86_400_000)}d ago`;
}

function SectionPanel({activeNav, sources, failed}: {activeNav:string; sources:DataSource[]; failed:boolean}) {
  if (activeNav === "sources" && failed) return <div className="section-card empty-analytics"><Database size={28}/><h2>Sources unavailable</h2><p>The source registry API could not be read. No demo source status is substituted.</p></div>;
  if (activeNav === "sources") return <div className="section-card"><div className="section-card-heading"><div><div className="eyebrow">CONNECTOR REGISTRY</div><h2>Data sources</h2><p>Provider metadata and integration readiness.</p></div><span className="status-pill">{sources.filter(source=>source.status==="connected").length} CONNECTED</span></div><div className="source-list">{sources.map(source=><div className="source-row" key={source.id}><div className="source-icon"><Database size={17}/></div><div className="source-main"><strong>{source.name}</strong><span>{source.provider} · {source.coverage}</span><small>{source.description}{source.lastError ? ` · Last error: ${source.lastError}` : ""}</small></div><div className="source-meta"><span>{source.kind}</span><b className={`source-status ${source.status}`}>{source.status}</b></div></div>)}</div></div>;
  if (activeNav === "analytics") return <div className="section-card empty-analytics"><BarChart3 size={28}/><h2>Analytics workspace</h2><p>Aggregated metrics will become available once real source data is ingested and coverage quality can be measured. No synthetic KPI is presented as an operational result.</p><div className="analytics-chips"><span>Event density</span><span>Recurrence index</span><span>Historical trend</span><span>Source coverage</span></div></div>;
  return <div className="section-card empty-analytics"><Settings2 size={28}/><h2>Platform settings</h2><p>Connector credentials, schedules and storage configuration will be managed here. Secrets must be supplied through environment variables, never committed to the repository.</p></div>;
}

type AnalyticsOverview = {
  events: { total: number; active: number; cleared: number };
  eventsByCategory: Array<{ category: string; count: number }>;
  eventsBySource: Array<{ id: string; name: string; count: number }>;
  roadSegments: number;
  latestCaptureAt: string | null;
  coverage: { status: string; explanation: string };
};

function AnalyticsPanel() {
  const [overview, setOverview] = useState<AnalyticsOverview | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/analytics/overview", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Analytics API unavailable");
        return response.json() as Promise<AnalyticsOverview>;
      })
      .then(setOverview)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);

  if (failed) return <div className="section-card empty-analytics"><BarChart3 size={28}/><h2>Analytics unavailable</h2><p>The analytics API could not read the persistent database. No illustrative KPI is substituted for operational data.</p></div>;
  if (!overview) return <div className="section-card empty-analytics"><BarChart3 size={28}/><h2>Loading analytics</h2><p>Reading aggregate indicators from the persistent data store…</p></div>;

  const maxCategory = Math.max(1, ...overview.eventsByCategory.map((item) => item.count));
  const maxSource = Math.max(1, ...overview.eventsBySource.map((item) => item.count));
  return <div className="section-card">
    <div className="section-card-heading"><div><div className="eyebrow">PERSISTED DATA · GLOBAL</div><h2>Analytics overview</h2><p>Aggregates are calculated from stored source records only.</p></div><span className="status-pill">DATABASE QUERY</span></div>
    <div className="metric-grid" style={{marginTop:16}}>
      <Metric icon={<CircleDot size={16}/>} label="TOTAL EVENTS" value={String(overview.events.total)} delta="Persisted normalized events" tone="blue"/>
      <Metric icon={<AlertTriangle size={16}/>} label="ACTIVE EVENTS" value={String(overview.events.active)} delta="Current normalized state" tone="amber"/>
      <Metric icon={<CheckCircle2 size={16}/>} label="CLEARED EVENTS" value={String(overview.events.cleared)} delta="Marked cleared by source" tone="cyan"/>
      <Metric icon={<Layers3 size={16}/>} label="ROAD SEGMENTS" value={String(overview.roadSegments)} delta="Source-linked geometries" tone="neutral"/>
    </div>
    <div className="bottom-grid" style={{marginTop:16}}>
      <div className="info-card">
        <div className="card-title"><Activity size={16}/><strong>Events by category</strong><span>{overview.eventsByCategory.length} CATEGORIES</span></div>
        {overview.eventsByCategory.length ? overview.eventsByCategory.map((item) => <div key={item.category} style={{display:"grid",gridTemplateColumns:"112px 1fr 32px",alignItems:"center",gap:8,marginTop:13,fontSize:9,color:"#91a3b6"}}><span>{categoryLabels[item.category] ?? item.category}</span><div style={{height:6,background:"#1b2b3c",borderRadius:4,overflow:"hidden"}}><div style={{height:"100%",width:`${(item.count / maxCategory) * 100}%`,background:"#4c9bd1",borderRadius:4}}/></div><strong style={{textAlign:"right",color:"#c8d4e0"}}>{item.count}</strong></div>) : <p style={{marginTop:14}}>No persisted events yet.</p>}
      </div>
      <div className="info-card">
        <div className="card-title"><Database size={16}/><strong>Events by source</strong><span>{overview.eventsBySource.length} SOURCES</span></div>
        {overview.eventsBySource.map((item) => <div key={item.id} style={{display:"grid",gridTemplateColumns:"112px 1fr 32px",alignItems:"center",gap:8,marginTop:13,fontSize:9,color:"#91a3b6"}}><span>{item.name}</span><div style={{height:6,background:"#1b2b3c",borderRadius:4,overflow:"hidden"}}><div style={{height:"100%",width:`${(item.count / maxSource) * 100}%`,background:"#55bca4",borderRadius:4}}/></div><strong style={{textAlign:"right",color:"#c8d4e0"}}>{item.count}</strong></div>)}
      </div>
    </div>
    <div className="coverage-card" style={{marginTop:16,padding:13,border:"1px solid #293b4e",borderRadius:6}}>
      <div className="card-title"><ShieldAlert size={16}/><strong>Source coverage</strong><span>{overview.coverage.status}</span></div>
      <p>{overview.coverage.explanation}</p>
      <p style={{marginTop:7}}>Latest raw capture: {overview.latestCaptureAt ? new Date(overview.latestCaptureAt).toLocaleString() : "No captured source payloads"}.</p>
    </div>
  </div>;
}

type ObservabilitySource = {
  id: string; name: string; provider: string; enabled: boolean;
  status: "DISABLED" | "HEALTHY" | "DEGRADED" | "FAILED" | "STALE" | "PROCESSING" | "PENDING";
  frequencySeconds: number | null; lastAttemptAt: string | null;
  lastSuccessfulCaptureAt: string | null; lastProcessedCaptureAt: string | null;
  lastErrorAt: string | null; ageSeconds: number | null; staleAfterSeconds: number | null;
  consecutiveFailures: number; pendingJobs: number; processingJobs: number; failedJobs: number;
  bytesReceived24h: number; recordsReceived24h: number; recordsAccepted24h: number;
  recordsRejected24h: number; duplicates24h: number; errors24h: number;
  rejectionRate24h: number | null; averageCaptureDurationMs: number | null;
  averageProcessingDurationMs: number | null; lastError: string | null;
};
type ObservabilityRun = {
  id: string; sourceId: string; sourceName: string; processType: string;
  startedAt: string; finishedAt: string | null; status: string; durationMs: number | null;
  recordsReceived: number; recordsAccepted: number; recordsRejected: number;
  duplicates: number; errorCount: number; attempts: number; lastError: string | null;
};
type ObservabilityAlert = {
  id: string; sourceId: string; sourceName: string; alertType: string; status: string;
  firstSeenAt: string; lastSeenAt: string; occurrences: number; details: Record<string, unknown>;
};

function formatOperationalAge(seconds: number | null) {
  if (seconds == null) return "Unknown";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`;
}

function ObservabilityPanel() {
  const [sources, setSources] = useState<ObservabilitySource[]>([]);
  const [runs, setRuns] = useState<ObservabilityRun[]>([]);
  const [alerts, setAlerts] = useState<ObservabilityAlert[]>([]);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [sourceFilter, setSourceFilter] = useState("ALL");
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const sourceParams = new URLSearchParams({ limit: "100" });
      if (statusFilter !== "ALL") sourceParams.set("status", statusFilter);
      if (sourceFilter !== "ALL") sourceParams.set("sourceId", sourceFilter);
      const runParams = new URLSearchParams({ limit: "20" });
      const alertParams = new URLSearchParams({ status: "ACTIVE", limit: "20" });
      if (sourceFilter !== "ALL") {
        runParams.set("sourceId", sourceFilter);
        alertParams.set("sourceId", sourceFilter);
      }
      const [sourceResponse, runResponse, alertResponse] = await Promise.all([
        fetch(`/api/v1/observability/sources?${sourceParams}`, { cache: "no-store", signal }),
        fetch(`/api/v1/observability/runs?${runParams}`, { cache: "no-store", signal }),
        fetch(`/api/v1/observability/alerts?${alertParams}`, { cache: "no-store", signal })
      ]);
      if (!sourceResponse.ok || !runResponse.ok || !alertResponse.ok) throw new Error("Observability API unavailable");
      const [sourcePayload, runPayload, alertPayload] = await Promise.all([
        sourceResponse.json(), runResponse.json(), alertResponse.json()
      ]);
      if (signal?.aborted) return;
      setSources(sourcePayload.data ?? []);
      setRuns(runPayload.data ?? []);
      setAlerts(alertPayload.data ?? []);
      setFailed(false);
    } catch {
      if (!signal?.aborted) setFailed(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [statusFilter, sourceFilter]);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const interval = window.setInterval(() => { void refresh(); }, 30_000);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [refresh]);

  const statusColor: Record<string, string> = {
    DISABLED: "#758391", HEALTHY: "#39b98a", DEGRADED: "#d9a441",
    FAILED: "#e56b6f", STALE: "#e28b45", PROCESSING: "#55a9e8", PENDING: "#9b8de0"
  };

  if (failed) return <div className="section-card empty-analytics"><Database size={28}/><h2>Observability unavailable</h2><p>The APIs could not read the database. A database error is not represented as an empty source list.</p></div>;
  if (loading) return <div className="section-card empty-analytics"><Database size={28}/><h2>Loading observability</h2><p>Reading source health, execution history and active alerts…</p></div>;

  return <div style={{display:"grid",gap:14}}>
    <div className="section-card">
      <div className="card-title"><Database size={16}/><strong>Source observability</strong><span>REFRESH 30S</span></div>
      <div style={{display:"flex",gap:8,flexWrap:"wrap",margin:"12px 0"}}>
        <select aria-label="Filter by source status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} style={{minWidth:170}}>
          <option value="ALL">All statuses</option>
          {["DISABLED","HEALTHY","DEGRADED","FAILED","STALE","PROCESSING","PENDING"].map((status) => <option key={status} value={status}>{status}</option>)}
        </select>
        <select aria-label="Filter by source" value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)} style={{minWidth:190}}>
          <option value="ALL">All sources</option>
          {sources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}
        </select>
      </div>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(260px,1fr))",gap:10}}>
        {sources.map((source) => <article key={source.id} style={{border:"1px solid #263746",borderRadius:7,padding:12,background:"#0d1924",minWidth:0}}>
          <div style={{display:"flex",justifyContent:"space-between",gap:8,alignItems:"center"}}>
            <strong style={{fontSize:13}}>{source.name}</strong>
            <span style={{fontSize:10,fontWeight:700,color:statusColor[source.status],border:`1px solid ${statusColor[source.status]}`,borderRadius:20,padding:"3px 7px"}}>{source.status}</span>
          </div>
          <div style={{fontSize:11,color:"#8fa1b2",marginTop:4}}>{source.provider} · {source.id}</div>
          <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:8,marginTop:12,fontSize:11}}>
            <div><span>Frequency</span><strong style={{display:"block"}}>{source.frequencySeconds ? `${Math.round(source.frequencySeconds / 60)} min` : "Not configured"}</strong></div>
            <div><span>Data age</span><strong style={{display:"block"}}>{formatOperationalAge(source.ageSeconds)}</strong></div>
            <div><span>Last attempt</span><strong style={{display:"block"}}>{source.lastAttemptAt ? new Date(source.lastAttemptAt).toLocaleString() : "Never"}</strong></div>
            <div><span>Last processed</span><strong style={{display:"block"}}>{source.lastProcessedCaptureAt ? new Date(source.lastProcessedCaptureAt).toLocaleString() : "Never"}</strong></div>
            <div><span>Failures in a row</span><strong style={{display:"block"}}>{source.consecutiveFailures}</strong></div>
            <div><span>Queue</span><strong style={{display:"block"}}>{source.pendingJobs} pending · {source.processingJobs} running</strong></div>
            <div><span>Accepted / rejected (24h)</span><strong style={{display:"block"}}>{source.recordsAccepted24h} / {source.recordsRejected24h}</strong></div>
            <div><span>Rejected rate (24h)</span><strong style={{display:"block"}}>{source.rejectionRate24h == null ? "—" : `${(source.rejectionRate24h * 100).toFixed(1)}%`}</strong></div>
            <div><span>Bytes received (24h)</span><strong style={{display:"block"}}>{(source.bytesReceived24h / 1024 / 1024).toFixed(2)} MiB</strong></div>
            <div><span>Duplicates / errors (24h)</span><strong style={{display:"block"}}>{source.duplicates24h} / {source.errors24h}</strong></div>
            <div><span>Average capture / normalize</span><strong style={{display:"block"}}>{source.averageCaptureDurationMs == null ? "—" : `${(source.averageCaptureDurationMs / 1000).toFixed(1)}s`} / {source.averageProcessingDurationMs == null ? "—" : `${(source.averageProcessingDurationMs / 1000).toFixed(1)}s`}</strong></div>
          </div>
          {source.lastError && <p style={{marginTop:10,padding:8,borderRadius:5,background:"#2b1d22",color:"#f0a0a0",fontSize:11}}>{source.lastError}</p>}
        </article>)}
        {sources.length === 0 && <p>No sources match these filters. This is not a road-safety assessment.</p>}
      </div>
    </div>
    <div className="section-card">
      <div className="card-title"><AlertTriangle size={16}/><strong>Active alerts</strong><span>{alerts.length} ACTIVE</span></div>
      {alerts.length ? <div style={{display:"grid",gap:8,marginTop:10}}>
        {alerts.map((alert) => <div key={alert.id} style={{display:"flex",justifyContent:"space-between",gap:10,borderBottom:"1px solid #263746",padding:"7px 0",fontSize:11}}>
          <div><strong>{alert.alertType.replaceAll("_"," ")}</strong><div style={{color:"#8fa1b2",marginTop:3}}>{alert.sourceName} · first seen {new Date(alert.firstSeenAt).toLocaleString()}</div></div>
          <span style={{color:"#e5a15b",whiteSpace:"nowrap"}}>{alert.occurrences} detections</span>
        </div>)}
      </div> : <p style={{fontSize:12,color:"#8fa1b2",marginTop:10}}>No active alerts. Notifications are disabled; alert state is persisted and deduplicated.</p>}
    </div>
    <div className="section-card">
      <div className="card-title"><Activity size={16}/><strong>Execution history</strong><span>LAST 20</span></div>
      <div style={{display:"grid",gap:7,marginTop:10}}>
        {runs.map((run) => <div key={run.id} style={{display:"grid",gridTemplateColumns:"minmax(120px,1.2fr) minmax(70px,.7fr) minmax(90px,.8fr) minmax(90px,.8fr)",gap:8,borderBottom:"1px solid #263746",padding:"7px 0",fontSize:10}}>
          <div><strong>{run.sourceName}</strong><div style={{color:"#8294a5"}}>{run.processType} · {new Date(run.startedAt).toLocaleString()}</div></div>
          <div>{run.status}</div><div>{run.recordsAccepted}/{run.recordsReceived} accepted</div>
          <div>{run.durationMs == null ? "—" : `${(run.durationMs / 1000).toFixed(1)}s`}</div>
        </div>)}
        {runs.length === 0 && <p>No executions recorded yet.</p>}
      </div>
    </div>
  </div>;
}

function Metric({icon,label,value,delta,tone}: {icon: React.ReactNode;label:string;value:string;delta:string;tone:string}) {
  return <div className="metric-card"><div className={`metric-icon ${tone}`}>{icon}</div><div className="metric-label">{label}</div><div className="metric-value">{value}</div><div className="metric-delta">{delta}</div></div>;
}


