"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity, AlertTriangle, BarChart3, CheckCircle2, ChevronDown, CircleDot,
  Clock3, CloudRain, Database, Filter, Layers3, LocateFixed, Map as MapIcon,
  Menu, RadioTower, Search, Settings2, ShieldAlert, Signal, X
} from "lucide-react";
import { demoEvents, sources as demoSources } from "@/lib/demo-data";
import type { DataSource, RoadEvent, RoadSegmentFeatureCollection, SourceKind, SourceStatus } from "@/lib/types";

const RoadMap = dynamic(() => import("./road-map").then((m) => m.RoadMap), {
  ssr: false,
  loading: () => <div className="map-loading">Initialising global map…</div>
});

const emptyRoadSegments: RoadSegmentFeatureCollection = { type: "FeatureCollection", features: [] };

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

type DataMode = "loading" | "database" | "demo";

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

function mapEvent(row: Record<string, unknown>): RoadEvent {
  const rawStatus = String(row.status ?? "UNKNOWN").toUpperCase();
  const status = rawStatus === "ACTIVE" ? "active" : rawStatus === "CLEARED" ? "cleared" : rawStatus === "PLANNED" ? "planned" : "unknown";
  const category = String(row.category ?? "UNKNOWN").toUpperCase() as RoadEvent["category"];
  return {
    id: String(row.id),
    sourceId: String(row.sourceId),
    sourceName: typeof row.sourceName === "string" ? row.sourceName : undefined,
    provider: typeof row.provider === "string" ? row.provider : undefined,
    externalId: typeof row.externalId === "string" ? row.externalId : undefined,
    category,
    title: typeof row.title === "string" && row.title ? row.title : categoryLabels[category] ?? category,
    description: typeof row.description === "string" ? row.description : "",
    severity: typeof row.severity === "string" ? row.severity : undefined,
    status,
    latitude: typeof row.latitude === "number" ? row.latitude : null,
    longitude: typeof row.longitude === "number" ? row.longitude : null,
    roadName: typeof row.roadName === "string" ? row.roadName : undefined,
    countryCode: typeof row.countryCode === "string" ? row.countryCode : undefined,
    occurredAt: typeof row.occurredAt === "string" ? row.occurredAt : null,
    publishedAt: typeof row.publishedAt === "string" ? row.publishedAt : null,
    sourceUpdatedAt: typeof row.sourceUpdatedAt === "string" ? row.sourceUpdatedAt : null,
    observedAt: typeof row.observedAt === "string" ? row.observedAt : null,
    expectedEndAt: typeof row.expectedEndAt === "string" ? row.expectedEndAt : null,
    ingestedAt: typeof row.ingestedAt === "string" ? row.ingestedAt : undefined,
    rawRecordId: typeof row.rawRecordId === "string" ? row.rawRecordId : undefined,
    parserVersion: typeof row.parserVersion === "string" ? row.parserVersion : undefined,
    provenance: row.provenance && typeof row.provenance === "object" ? row.provenance as Record<string, unknown> : undefined,
    confidence: typeof row.confidence === "number" ? row.confidence : typeof row.confidence === "string" && Number.isFinite(Number(row.confidence)) ? Number(row.confidence) : undefined,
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
  const [dataMode, setDataMode] = useState<DataMode>("loading");
  const [liveEvents, setLiveEvents] = useState<RoadEvent[] | null>(null);
  const [sourceRegistry, setSourceRegistry] = useState<DataSource[]>([]);
  const [roadSegments, setRoadSegments] = useState<RoadSegmentFeatureCollection>(emptyRoadSegments);
  const [roadsTruncated, setRoadsTruncated] = useState(false);
  const [eventsTruncated, setEventsTruncated] = useState(false);
  const [eventsTotal, setEventsTotal] = useState<number | null>(null);
  const [roadsAvailable, setRoadsAvailable] = useState(true);
  const requestRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/sources", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Source registry unavailable");
        return response.json();
      })
      .then((payload: { data?: Record<string, unknown>[] }) => {
        setSourceRegistry((payload.data ?? []).map(mapSource));
      })
      .catch(() => {
        if (!controller.signal.aborted) setSourceRegistry([]);
      });
    return () => controller.abort();
  }, []);

  const handleViewportChange = useCallback(async (bbox: string) => {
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
      if (!eventsResponse.ok) throw new Error("Events API unavailable");
      const eventsPayload = await eventsResponse.json();
      const roadsPayload = roadsResponse.ok ? await roadsResponse.json() : emptyRoadSegments;
      if (controller.signal.aborted) return;
      setLiveEvents((eventsPayload.data ?? []).map(mapEvent));
      setEventsTruncated(Boolean(eventsPayload.pagination?.hasMore));
      setEventsTotal(typeof eventsPayload.pagination?.total === "number" ? eventsPayload.pagination.total : null);
      setRoadSegments(roadsPayload);
      setRoadsAvailable(roadsResponse.ok);
      setRoadsTruncated(Boolean(roadsPayload.truncated));
      setDataMode("database");
    } catch {
      if (controller.signal.aborted) return;
      setLiveEvents(null);
      setEventsTruncated(false);
      setEventsTotal(null);
      setRoadSegments(emptyRoadSegments);
      setRoadsAvailable(false);
      setRoadsTruncated(false);
      setDataMode("demo");
    }
  }, []);

  useEffect(() => () => requestRef.current?.abort(), []);

  const displayEvents = liveEvents ?? (dataMode === "demo" ? demoEvents : []);
  const displaySources = dataMode === "demo" ? demoSources : sourceRegistry;
  const filteredEvents = useMemo(() => displayEvents.filter((event) => {
    const matchesCategory = category === "ALL" || event.category === category;
    const matchesSource = sourceFilter === "ALL" || event.sourceId === sourceFilter;
    const matchesQuery = `${event.title} ${event.roadName ?? ""} ${event.description}`.toLowerCase().includes(query.toLowerCase());
    return matchesCategory && matchesSource && matchesQuery;
  }), [displayEvents, category, sourceFilter, query]);

  const selectedEvent = filteredEvents.find((event) => event.id === selected) ?? null;
  const connectedSources = displaySources.filter((source) => source.status === "connected").length;
  const latestEventAt = liveEvents?.reduce<string | null>((latest, event) => {
    const candidate = event.sourceUpdatedAt ?? event.observedAt ?? event.publishedAt;
    return candidate && (!latest || candidate > latest) ? candidate : latest;
  }, null) ?? null;

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark"><Activity size={19} /></div>
          <div><strong>ROAD<span>INTEL</span></strong><small>INFRASTRUCTURE OBSERVATORY</small></div>
        </div>
        <div className="topbar-center"><span className="live-dot" /> ROAD INTELLIGENCE <span className="topbar-separator">/</span> GLOBAL WORKSPACE</div>
        <div className="topbar-actions"><span className="environment-tag">{dataMode === "database" ? "DATABASE CONNECTED" : dataMode === "loading" ? "CONNECTING" : "DEMO FALLBACK"}</span><button className="icon-button mobile-only" aria-label="Toggle navigation" onClick={() => setMobileMenu(!mobileMenu)}><Menu size={18}/></button><div className="avatar">RI</div></div>
      </header>

      <div className="workspace">
        <aside className={`sidebar ${mobileMenu ? "sidebar-open" : ""}`}>
          <div className="workspace-label">WORKSPACE</div>
          <div className="workspace-select"><div className="workspace-symbol">G</div><div><strong>Global network</strong><small>All territories</small></div><ChevronDown size={15}/></div>
          <div className="nav-label">OBSERVATORY</div>
          <nav>{navItems.map(({id, label, icon: Icon}) => <button key={id} onClick={() => {setActiveNav(id); setMobileMenu(false);}} className={activeNav === id ? "nav-item active" : "nav-item"}><Icon size={17}/>{label}{id === "sources" && <span className="nav-count">{String(displaySources.length).padStart(2,"0")}</span>}</button>)}</nav>

          <div className="sidebar-divider"/>
          {activeNav === "map" && <>
            <div className="filter-heading"><span>MAP FILTERS</span><Filter size={14}/></div>
            <label className="field-label" htmlFor="event-search">Search events</label>
            <div className="search-field"><Search size={15}/><input id="event-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Road, location, event…"/></div>
            <label className="field-label" htmlFor="category-filter">Category</label>
            <select id="category-filter" value={category} onChange={(e) => setCategory(e.target.value)}><option value="ALL">All categories</option>{Object.entries(categoryLabels).map(([key,value]) => <option value={key} key={key}>{value}</option>)}</select>
            <label className="field-label" htmlFor="source-filter">Data source</label>
            <select id="source-filter" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}><option value="ALL">All sources</option>{displaySources.map((source) => <option key={source.id} value={source.id}>{source.name}</option>)}</select>
            <div className="filter-heading layers-heading"><span>MAP LAYERS</span><Layers3 size={14}/></div>
            <button className={`layer-toggle ${showRoads ? "layer-on" : ""}`} onClick={() => setShowRoads(!showRoads)}><span className="layer-swatch road-swatch"/><span>Imported road segments</span><span className="toggle"><i/></span></button>
            <button className={`layer-toggle ${showHeatmap ? "layer-on" : ""}`} onClick={() => setShowHeatmap(!showHeatmap)}><span className="layer-swatch heat-swatch"/><span>Event density</span><span className="toggle"><i/></span></button>
            <div className="coverage-note"><ShieldAlert size={15}/><span>{dataMode === "demo" ? "Database unavailable. Preview markers are illustrative and are not live traffic data." : dataMode === "loading" ? "Connecting to the persistent geospatial API…" : "Source coverage is not yet computed. An empty area does not imply an absence of road problems."}</span></div>
          </>}
          {activeNav !== "map" && <div className="section-placeholder"><Activity size={20}/><strong>{navItems.find(n => n.id === activeNav)?.label}</strong><span>This section is part of the MVP foundation and is being built next.</span></div>}
          <div className="sidebar-bottom"><div className="user-row"><div className="avatar user-avatar">LM</div><div><strong>Platform admin</strong><small>Workspace owner</small></div><ChevronDown size={14}/></div><small>ROAD INTELLIGENCE · v0.1.0</small></div>
        </aside>

        <section className="main-panel">
          <div className="page-heading"><div><div className="eyebrow">GEOSPATIAL INTELLIGENCE <span>•</span> WORLDWIDE</div><h1>{activeNav === "map" ? "Road network observatory" : navItems.find(n => n.id === activeNav)?.label}</h1><p>Explore road events, infrastructure context and data coverage across territories.</p></div><div className="heading-actions"><button className="secondary-button"><Clock3 size={15}/> Current extent <ChevronDown size={13}/></button><button className="primary-button"><RadioTower size={15}/> {connectedSources} connected sources</button></div></div>

          <div className="metric-grid">
            <Metric icon={<CircleDot size={16}/>} label="EVENTS IN VIEW" value={String(filteredEvents.length).padStart(2,"0")} delta={dataMode === "database" ? eventsTruncated ? "First 500 loaded · more available" : "Persisted records" : dataMode === "demo" ? "Illustrative sample" : "Waiting for database"} tone="blue"/>
            <Metric icon={<AlertTriangle size={16}/>} label="ACTIVE EVENTS" value={String(filteredEvents.filter(e=>e.status==="active").length).padStart(2,"0")} delta={dataMode === "database" ? "Current database state" : "Not operational data"} tone="amber"/>
            <Metric icon={<Database size={16}/>} label="REGISTERED SOURCES" value={String(displaySources.length).padStart(2,"0")} delta={`${connectedSources} connected · ${displaySources.length - connectedSources} not active`} tone="cyan"/>
            <Metric icon={<Signal size={16}/>} label="LATEST SOURCE EVENT" value={latestEventAt ? new Date(latestEventAt).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"}) : "—"} delta={latestEventAt ? new Date(latestEventAt).toLocaleDateString() : "No verified timestamp"} tone="neutral"/>
          </div>

          {activeNav === "map" ? <div className="map-card">
            <div className="map-toolbar"><div className="map-title"><MapIcon size={16}/><strong>Global road intelligence map</strong><span className="map-status">{dataMode === "database" ? "DATABASE" : dataMode === "demo" ? "DEMO PREVIEW" : "CONNECTING"}</span></div><div className="map-legend"><span><i className="legend-dot accident"/>Incident</span><span><i className="legend-dot works"/>Roadworks</span><span><i className="legend-dot weather"/>Weather</span></div></div>
            <div className="map-content"><RoadMap events={filteredEvents} roadSegments={roadSegments} selectedId={selected} onSelect={setSelected} onViewportChange={handleViewportChange} showHeatmap={showHeatmap} showRoads={showRoads}/>{selectedEvent && <div className="event-detail"><button aria-label="Close event details" className="detail-close" onClick={()=>setSelected(null)}><X size={15}/></button><div className={`event-category ${selectedEvent.category.toLowerCase()}`}>{categoryLabels[selectedEvent.category] ?? selectedEvent.category}</div><h3>{selectedEvent.title}</h3><p>{selectedEvent.description || "No description supplied by the source."}</p><div className="detail-row"><span>Source</span><strong>{selectedEvent.sourceName ?? displaySources.find(s=>s.id===selectedEvent.sourceId)?.name ?? selectedEvent.sourceId}</strong></div><div className="detail-row"><span>Road</span><strong>{selectedEvent.roadName ?? "Not specified"}</strong></div><div className="detail-row"><span>Status</span><strong>{selectedEvent.status}</strong></div><div className="detail-row"><span>Observed</span><strong>{selectedEvent.observedAt ? new Date(selectedEvent.observedAt).toLocaleString() : "Not supplied"}</strong></div>{selectedEvent.isDemo ? <div className="detail-demo">Illustrative preview data · not a verified observation</div> : <div className="detail-demo">Raw record: {selectedEvent.rawRecordId ?? "Reference unavailable"} · Parser: {selectedEvent.parserVersion ?? "Not supplied"}</div>}</div>}</div>
            <div className="map-footer"><span><LocateFixed size={14}/> Global extent · live viewport queries</span><span>{filteredEvents.length} {dataMode === "database" ? "persisted records" : "illustrative records"}{eventsTruncated && eventsTotal !== null ? ` · ${eventsTotal} total in extent (first 500 loaded)` : ""} <span className="footer-divider">·</span> {roadSegments.features.length} road segments{roadsTruncated ? " · segment result capped" : dataMode === "database" && !roadsAvailable ? " · road query unavailable" : ""}</span></div>
          </div> : activeNav === "analytics" ? <AnalyticsPanel/> : <SectionPanel activeNav={activeNav} sources={displaySources}/>}
          <div className="bottom-grid"><div className="info-card"><div className="card-title"><Activity size={16}/> <strong>Data integrity principles</strong><span>CORE</span></div><div className="integrity-items"><div><CheckCircle2 size={15}/><span>Source provenance retained</span></div><div><CheckCircle2 size={15}/><span>Events separated from physical defects</span></div><div><CheckCircle2 size={15}/><span>Coverage gaps explicitly represented</span></div></div></div><div className="info-card coverage-card"><div className="card-title"><CloudRain size={16}/> <strong>Coverage overview</strong><span>NOT COMPUTED</span></div><p>Global data coverage will be calculated after source connectors are integrated. An empty map area must never imply that roads are problem-free.</p></div></div>
        </section>
      </div>
    </main>
  );
}

function Metric({icon,label,value,delta,tone}: {icon: React.ReactNode;label:string;value:string;delta:string;tone:string}) {
  return <div className="metric-card"><div className={`metric-icon ${tone}`}>{icon}</div><div className="metric-label">{label}</div><div className="metric-value">{value}</div><div className="metric-delta">{delta}</div></div>;
}

function SectionPanel({activeNav, sources}: {activeNav:string; sources:DataSource[]}) {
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
