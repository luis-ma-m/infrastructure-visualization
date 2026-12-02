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
import type { RoadEvent, RoadSegmentFeatureCollection, TrafficCamera } from "@/lib/types";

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
  { id: "sources", label: "Sources", icon: Database },
  { id: "settings", label: "Settings", icon: Settings2 }
] as const;


const emptyRoadSegments: RoadSegmentFeatureCollection = { type: "FeatureCollection", features: [] };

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

export function RoadIntelligenceApp() {
  const [activeNav, setActiveNav] = useState<(typeof navItems)[number]["id"]>("map");
  const [selected, setSelected] = useState<string | null>(null);
  const [category, setCategory] = useState("ALL");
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


  const handleViewportChange = useCallback(async (bbox: string) => {
    lastBboxRef.current = bbox;
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    const params = new URLSearchParams({ bbox, limit: "500" });
    const roadParams = new URLSearchParams({ bbox, limit: "3000" });
    try {
      const [eventsResponse, roadsResponse] = await Promise.all([
        fetch(`/api/v1/events?${params}`, { signal: controller.signal, cache: "no-store" }),
        fetch(`/api/v1/road-segments?${roadParams}`, { signal: controller.signal, cache: "no-store" })
      ]);
      if (!eventsResponse.ok) throw new Error("Road events API unavailable");
      const payload = await eventsResponse.json() as {
        data?: Record<string, unknown>[];
        pagination?: { total?: number; hasMore?: boolean };
        dataStatus?: { latestProcessedCaptureAt?: string | null };
      };
      if (controller.signal.aborted) return;
      const nextEvents = (payload.data ?? []).map(mapApiEvent);
      setLiveEvents(nextEvents);
      setEventsTruncated(Boolean(payload.pagination?.hasMore));
      setLatestProcessedCaptureAt(payload.dataStatus?.latestProcessedCaptureAt ?? null);
      setDataMode(nextEvents.length ? "database" : "empty");
      if (roadsResponse.ok) {
        const roadPayload = await roadsResponse.json() as RoadSegmentFeatureCollection;
        setRoadSegments(roadPayload);
      } else {
        setRoadSegments(emptyRoadSegments);
      }
    } catch {
      if (!controller.signal.aborted) setDataMode("unavailable");
    }
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (lastBboxRef.current) void handleViewportChange(lastBboxRef.current);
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
    const interval = window.setInterval(() => { void refreshCameras(); }, 60_000);
    return () => window.clearInterval(interval);
  }, [refreshCameras]);

  const filteredEvents = useMemo(() => liveEvents.filter((event) => {
    const matchesCategory = category === "ALL" || event.category === category;
    const matchesSource = sourceFilter === "ALL" || event.sourceId === sourceFilter;
    const matchesQuery = `${event.title} ${event.roadName ?? ""}`.toLowerCase().includes(query.toLowerCase());
    return matchesCategory && matchesSource && matchesQuery;
  }), [liveEvents, category, sourceFilter, query]);

  const selectedEvent = liveEvents.find((event) => event.id === selected) ?? null;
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
        <aside className={`sidebar ${mobileMenu ? "sidebar-open" : ""}`}>
          <div className="workspace-label">WORKSPACE</div>
          <div className="workspace-select"><div className="workspace-symbol">G</div><div><strong>Global network</strong><small>All territories</small></div><ChevronDown size={15}/></div>
          <div className="nav-label">OBSERVATORY</div>
          <nav>{navItems.map(({id, label, icon: Icon}) => <button key={id} onClick={() => {setActiveNav(id); setMobileMenu(false);}} className={activeNav === id ? "nav-item active" : "nav-item"}><Icon size={17}/>{label}{id === "sources" && <span className="nav-count">07</span>}</button>)}</nav>

          <div className="sidebar-divider"/>
          {activeNav === "map" && <>
            <div className="filter-heading"><span>MAP FILTERS</span><Filter size={14}/></div>
            <label className="field-label" htmlFor="event-search">Search events</label>
            <div className="search-field"><Search size={15}/><input id="event-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Road, location, event…"/></div>
            <label className="field-label" htmlFor="category-filter">Category</label>
            <select id="category-filter" value={category} onChange={(e) => setCategory(e.target.value)}><option value="ALL">All categories</option>{Object.entries(categoryLabels).map(([key,value]) => <option value={key} key={key}>{value}</option>)}</select>
            <label className="field-label" htmlFor="source-filter">Data source</label>
            <select id="source-filter" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}><option value="ALL">All sources</option>{sources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}</select>
            <div className="filter-heading layers-heading"><span>MAP LAYERS</span><Layers3 size={14}/></div>
            <button className={`layer-toggle ${showRoads ? "layer-on" : ""}`} onClick={() => setShowRoads(!showRoads)}><span className="layer-swatch road-swatch"/><span>Road network</span><span className="toggle"><i/></span></button>
            <button className={`layer-toggle ${showHeatmap ? "layer-on" : ""}`} onClick={() => setShowHeatmap(!showHeatmap)}><span className="layer-swatch heat-swatch"/><span>Event density</span><span className="toggle"><i/></span></button>
            <button className={`layer-toggle ${showCameras ? "layer-on" : ""}`} onClick={() => setShowCameras(!showCameras)}><span className="layer-swatch" style={{background:"#45c6a5"}}/><span>Traffic cameras</span><span className="toggle"><i/></span></button>
            <div className="coverage-note"><Camera size={15}/><span>{cameraError ? "Camera catalogue unavailable." : cameras.length ? `${cameras.length.toLocaleString()} cameras · last processed ${cameraCatalogue?.latestProcessedCaptureAt ? new Date(cameraCatalogue.latestProcessedCaptureAt).toLocaleString() : "not yet processed"} · pending ${cameraCatalogue?.pendingCaptures ?? 0} · failed ${cameraCatalogue?.failedCaptures ?? 0}` : "No DGT camera catalogue has been imported yet. Camera data is not assumed to be empty."}</span></div>
            <div className="coverage-note"><ShieldAlert size={15}/><span>{dataMode === "unavailable" ? "Database query failed. No demo data is substituted." : dataMode === "empty" ? "No matching normalized events in this viewport. This does not indicate safe roads." : "Only persisted normalized events are displayed; missing provider timestamps remain unknown."}</span></div>
          </>}
          {activeNav !== "map" && <div className="section-placeholder"><Activity size={20}/><strong>{navItems.find(n => n.id === activeNav)?.label}</strong><span>This section is part of the MVP foundation and is being built next.</span></div>}
          <div className="sidebar-bottom"><div className="user-row"><div className="avatar user-avatar">LM</div><div><strong>Platform admin</strong><small>Workspace owner</small></div><ChevronDown size={14}/></div><small>ROAD INTELLIGENCE · v0.1.0</small></div>
        </aside>

        <section className="main-panel">
          <div className="page-heading"><div><div className="eyebrow">GEOSPATIAL INTELLIGENCE <span>•</span> WORLDWIDE</div><h1>{activeNav === "map" ? "Road network observatory" : navItems.find(n => n.id === activeNav)?.label}</h1><p>Explore road events, infrastructure context and data coverage across territories.</p></div><div className="heading-actions"><button className="secondary-button"><Clock3 size={15}/> Last 24 hours <ChevronDown size={13}/></button><button className="primary-button"><RadioTower size={15}/> Sources status</button></div></div>

          <div className="metric-grid">
            <Metric icon={<CircleDot size={16}/>} label="EVENTS IN VIEW" value={String(filteredEvents.length).padStart(2,"0")} delta={dataMode === "database" ? "Normalized records" : dataMode === "empty" ? "No matching records" : dataMode === "unavailable" ? "API unavailable" : "Loading"} tone="blue"/>
            <Metric icon={<AlertTriangle size={16}/>} label="ACTIVE EVENTS" value={String(filteredEvents.filter(e=>e.status==="active").length).padStart(2,"0")} delta={dataMode === "database" ? "Database records" : "No verified active records"} tone="amber"/>
            <Metric icon={<Database size={16}/>} label="REGISTERED SOURCES" value="07" delta="0 connected · 7 planned" tone="cyan"/>
            <Metric icon={<Signal size={16}/>} label="DATA FRESHNESS" value="—" delta="No live ingestion yet" tone="neutral"/>
          </div>

          {activeNav === "map" ? <div className="map-card">
            <div className="map-toolbar"><div className="map-title"><MapIcon size={16}/><strong>Global road intelligence map</strong><span className="map-status">PREVIEW</span></div><div className="map-legend"><span><i className="legend-dot accident"/>Incident</span><span><i className="legend-dot works"/>Roadworks</span><span><i className="legend-dot weather"/>Weather</span><span><i className="legend-dot" style={{background:"#45c6a5"}}/>Camera</span></div></div>
            <div className="map-content"><RoadMap events={filteredEvents} roadSegments={roadSegments} onViewportChange={handleViewportChange} cameras={cameras} selectedCameraId={selectedCameraId} onSelectCamera={(id) => {setSelectedCameraId(id); setSelected(null);}} showCameras={showCameras} selectedId={selected} onSelect={(id) => {setSelected(id); setSelectedCameraId(null);}} showHeatmap={showHeatmap} showRoads={showRoads}/>{selectedEvent && <div className="event-detail"><button aria-label="Close event details" className="detail-close" onClick={()=>setSelected(null)}><X size={15}/></button><div className={`event-category ${selectedEvent.category.toLowerCase()}`}>{categoryLabels[selectedEvent.category] ?? selectedEvent.category}</div><h3>{selectedEvent.title}</h3><p>{selectedEvent.description}</p><div className="detail-row"><span>Source</span><strong>{sources.find(s=>s.id===selectedEvent.sourceId)?.name}</strong></div><div className="detail-row"><span>Road</span><strong>{selectedEvent.roadName ?? "Not specified"}</strong></div><div className="detail-row"><span>Status</span><strong>{selectedEvent.status}</strong></div><div className="detail-demo">Normalized provider record · observed: {selectedEvent.observedAt ?? "not supplied"} · captured: {selectedEvent.fetchedAt ?? "unknown"} · ingested: {selectedEvent.ingestedAt ?? "unknown"} · parser: {selectedEvent.parserVersion ?? "unknown"}</div></div>}{selectedCamera && <div className="event-detail camera-detail"><button aria-label="Close camera details" className="detail-close" onClick={() => setSelectedCameraId(null)}><X size={15}/></button><div className="event-category">DGT TRAFFIC CAMERA</div><h3>{selectedCamera.roadName ?? `Camera ${selectedCamera.externalId}`}</h3><Image src={selectedCamera.imageUrl} alt={`Current image from DGT camera ${selectedCamera.externalId}`} width={640} height={360} unoptimized onLoad={() => void refreshCameras()} onError={() => void refreshCameras()} style={{width:"100%",height:150,objectFit:"cover",borderRadius:5,background:"#101d2a",margin:"8px 0"}}/><div className="detail-row"><span>Camera ID</span><strong>{selectedCamera.externalId}</strong></div><div className="detail-row"><span>Road / PK</span><strong>{selectedCamera.roadName ?? "—"} · {selectedCamera.kilometerPoint ?? "—"}</strong></div><div className="detail-row"><span>Direction</span><strong>{selectedCamera.direction ?? "Not specified"}</strong></div><div className="detail-row"><span>Province code</span><strong>{selectedCamera.provinceCode ?? "Not specified"}</strong></div><div className="detail-row"><span>Catalogue date</span><strong>{selectedCamera.sourceDate ?? "Not supplied"}</strong></div><div className="detail-row"><span>Catalogue presence</span><strong>{selectedCamera.catalogPresenceStatus ?? "UNKNOWN"}</strong></div><div className="detail-row"><span>Last seen in catalogue</span><strong>{selectedCamera.lastSeenInCatalogAt ? new Date(selectedCamera.lastSeenInCatalogAt).toLocaleString() : "Unknown"}</strong></div><div className="detail-row"><span>Image status</span><strong>{selectedCamera.imageStatus ?? "UNKNOWN"}</strong></div><div className="detail-row"><span>Last image received</span><strong>{selectedCamera.imageFetchedAt ? new Date(selectedCamera.imageFetchedAt).toLocaleString() : "Not received"}</strong></div><div className="detail-row"><span>Image age</span><strong>{selectedCamera.imageAgeSeconds != null ? `${Math.floor(selectedCamera.imageAgeSeconds / 60)} min ${selectedCamera.imageAgeSeconds % 60} sec` : "Unknown"}</strong></div><div className="detail-demo">{selectedCamera.imageError ?? "Images are requested only for selected cameras and cached for 60 seconds. No bulk frame downloads or image history."}</div></div>}
            </div>
            <div className="map-footer"><span><LocateFixed size={14}/> Global extent · preview centered on Southern Europe</span><span>{filteredEvents.length} normalized events{eventsTruncated ? " · viewport results capped" : ""}{latestProcessedCaptureAt ? ` · last processed capture ${new Date(latestProcessedCaptureAt).toLocaleString()}` : " · no processed capture"} <span className="footer-divider">·</span> {cameras.length} imported cameras</span></div>
          </div> : <SectionPanel activeNav={activeNav}/>}
          <div className="bottom-grid"><div className="info-card"><div className="card-title"><Activity size={16}/> <strong>Data integrity principles</strong><span>CORE</span></div><div className="integrity-items"><div><CheckCircle2 size={15}/><span>Source provenance retained</span></div><div><CheckCircle2 size={15}/><span>Events separated from physical defects</span></div><div><CheckCircle2 size={15}/><span>Coverage gaps explicitly represented</span></div></div></div><div className="info-card coverage-card"><div className="card-title"><CloudRain size={16}/> <strong>Coverage overview</strong><span>NOT CONNECTED</span></div><p>Global data coverage will be calculated after source connectors are integrated. An empty map area must never imply that roads are problem-free.</p></div></div>
        </section>
      </div>
    </main>
  );
}

function Metric({icon,label,value,delta,tone}: {icon: React.ReactNode;label:string;value:string;delta:string;tone:string}) {
  return <div className="metric-card"><div className={`metric-icon ${tone}`}>{icon}</div><div className="metric-label">{label}</div><div className="metric-value">{value}</div><div className="metric-delta">{delta}</div></div>;
}

function SectionPanel({activeNav}: {activeNav:string}) {
  if (activeNav === "sources") return <div className="section-card"><div className="section-card-heading"><div><div className="eyebrow">CONNECTOR REGISTRY</div><h2>Data sources</h2><p>Provider metadata and integration readiness.</p></div><span className="status-pill">0 CONNECTED</span></div><div className="source-list">{sources.map(source=><div className="source-row" key={source.id}><div className="source-icon"><Database size={17}/></div><div className="source-main"><strong>{source.name}</strong><span>{source.provider} · {source.coverage}</span><small>{source.description}</small></div><div className="source-meta"><span>{source.kind}</span><b className={`source-status ${source.status}`}>{source.status}</b></div></div>)}</div></div>;
  if (activeNav === "analytics") return <div className="section-card empty-analytics"><BarChart3 size={28}/><h2>Analytics workspace</h2><p>Aggregated metrics will become available once real source data is ingested and coverage quality can be measured. No synthetic KPI is presented as an operational result.</p><div className="analytics-chips"><span>Event density</span><span>Recurrence index</span><span>Historical trend</span><span>Source coverage</span></div></div>;
  return <div className="section-card empty-analytics"><Settings2 size={28}/><h2>Platform settings</h2><p>Connector credentials, schedules and storage configuration will be managed here. Secrets must be supplied through environment variables, never committed to the repository.</p></div>;
}
