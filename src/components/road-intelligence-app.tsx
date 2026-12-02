"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Image from "next/image";
import {
  Activity, AlertTriangle, BarChart3, Camera, CheckCircle2, ChevronDown, CircleDot,
  Clock3, CloudRain, Database, Filter, Layers3, LocateFixed, Map as MapIcon,
  Menu, RadioTower, Search, Settings2, ShieldAlert, Signal, X
} from "lucide-react";
import { demoEvents, sources } from "@/lib/demo-data";
import type { RoadEvent, TrafficCamera } from "@/lib/types";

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
  const [liveEvents, setLiveEvents] = useState<RoadEvent[]>([]);
  const [hasLiveCapture, setHasLiveCapture] = useState(false);
  const [latestCaptureAt, setLatestCaptureAt] = useState<string | null>(null);
  const [eventsUnavailable, setEventsUnavailable] = useState(false);
  const [showCameras, setShowCameras] = useState(true);
  const [selectedCameraId, setSelectedCameraId] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/cameras?limit=2000", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Camera API unavailable");
        return response.json() as Promise<{ data: TrafficCamera[] }>;
      })
      .then((result) => setCameras(result.data ?? []))
      .catch(() => { if (!controller.signal.aborted) setCameraError(true); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    let disposed = false;
    let inFlight = false;

    const loadEvents = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const response = await fetch("/api/v1/events?limit=2000", { cache: "no-store" });
        if (!response.ok) throw new Error("Road events API unavailable");
        const result = await response.json() as {
          data: Array<Omit<RoadEvent, "status" | "isDemo"> & { status: string }>;
          hasLiveCapture: boolean;
          latestCaptureAt: string | null;
        };
        if (disposed) return;
        setLiveEvents((result.data ?? []).map((event) => ({
          ...event,
          status: event.status === "ACTIVE" ? "active" : event.status === "CLEARED" ? "cleared" : "unknown",
          isDemo: false
        })) as RoadEvent[]);
        setHasLiveCapture(Boolean(result.hasLiveCapture));
        setLatestCaptureAt(result.latestCaptureAt);
        setEventsUnavailable(false);
      } catch {
        if (!disposed) setEventsUnavailable(true);
      } finally {
        inFlight = false;
      }
    };

    void loadEvents();
    const interval = window.setInterval(() => { void loadEvents(); }, 60_000);
    return () => {
      disposed = true;
      window.clearInterval(interval);
    };
  }, []);

  const availableEvents = hasLiveCapture ? liveEvents : demoEvents;

  const filteredEvents = useMemo(() => availableEvents.filter((event) => {
    const matchesCategory = category === "ALL" || event.category === category;
    const matchesSource = sourceFilter === "ALL" || event.sourceId === sourceFilter;
    const matchesQuery = `${event.title} ${event.roadName ?? ""}`.toLowerCase().includes(query.toLowerCase());
    return matchesCategory && matchesSource && matchesQuery;
  }), [availableEvents, category, sourceFilter, query]);

  const selectedEvent = availableEvents.find((event) => event.id === selected) ?? null;
  const selectedCamera = cameras.find((camera) => camera.externalId === selectedCameraId) ?? null;

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark"><Activity size={19} /></div>
          <div><strong>ROAD<span>INTEL</span></strong><small>INFRASTRUCTURE OBSERVATORY</small></div>
        </div>
        <div className="topbar-center"><span className="live-dot" /> PLATFORM PREVIEW <span className="topbar-separator">/</span> GLOBAL WORKSPACE</div>
        <div className="topbar-actions"><span className="environment-tag">{hasLiveCapture ? "LIVE DATA" : eventsUnavailable ? "DATA UNAVAILABLE" : "DEMO DATA"}</span><button className="icon-button mobile-only" aria-label="Toggle navigation" onClick={() => setMobileMenu(!mobileMenu)}><Menu size={18}/></button><div className="avatar">RI</div></div>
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
            <div className="coverage-note"><Camera size={15}/><span>{cameraError ? "Camera catalogue unavailable." : cameras.length ? `${cameras.length.toLocaleString()} cameras imported from the DGT catalogue.` : "No DGT camera catalogue has been imported yet. Camera data is not assumed to be empty."}</span></div>
            <div className="coverage-note"><ShieldAlert size={15}/><span>{hasLiveCapture ? "Live DGT eTraffic capture detected. Events shown on the map come from normalized provider records." : eventsUnavailable ? "The live events API could not be reached. Demo records remain clearly labelled." : "No DGT eTraffic capture has been imported yet. The map is showing illustrative demo records."}</span></div>
          </>}
          {activeNav !== "map" && <div className="section-placeholder"><Activity size={20}/><strong>{navItems.find(n => n.id === activeNav)?.label}</strong><span>This section is part of the MVP foundation and is being built next.</span></div>}
          <div className="sidebar-bottom"><div className="user-row"><div className="avatar user-avatar">LM</div><div><strong>Platform admin</strong><small>Workspace owner</small></div><ChevronDown size={14}/></div><small>ROAD INTELLIGENCE · v0.1.0</small></div>
        </aside>

        <section className="main-panel">
          <div className="page-heading"><div><div className="eyebrow">GEOSPATIAL INTELLIGENCE <span>•</span> WORLDWIDE</div><h1>{activeNav === "map" ? "Road network observatory" : navItems.find(n => n.id === activeNav)?.label}</h1><p>Explore road events, infrastructure context and data coverage across territories.</p></div><div className="heading-actions"><button className="secondary-button"><Clock3 size={15}/> Last 24 hours <ChevronDown size={13}/></button><button className="primary-button"><RadioTower size={15}/> Sources status</button></div></div>

          <div className="metric-grid">
            <Metric icon={<CircleDot size={16}/>} label="EVENTS IN VIEW" value={String(filteredEvents.length).padStart(2,"0")} delta={hasLiveCapture ? "Provider records" : "Illustrative sample"} tone="blue"/>
            <Metric icon={<AlertTriangle size={16}/>} label="ACTIVE EVENTS" value={String(filteredEvents.filter(e=>e.status==="active").length).padStart(2,"0")} delta={hasLiveCapture ? "Reported active" : "Demo records only"} tone="amber"/>
            <Metric icon={<Database size={16}/>} label="REGISTERED SOURCES" value="07" delta="0 connected · 7 planned" tone="cyan"/>
            <Metric icon={<Signal size={16}/>} label="DATA FRESHNESS" value={latestCaptureAt ? formatAge(latestCaptureAt) : "—"} delta={latestCaptureAt ? `Last capture ${new Date(latestCaptureAt).toLocaleString()}` : "No live ingestion yet"} tone="neutral"/>
          </div>

          {activeNav === "map" ? <div className="map-card">
            <div className="map-toolbar"><div className="map-title"><MapIcon size={16}/><strong>Global road intelligence map</strong><span className="map-status">{hasLiveCapture ? "LIVE" : "DEMO"}</span></div><div className="map-legend"><span><i className="legend-dot accident"/>Incident</span><span><i className="legend-dot works"/>Roadworks</span><span><i className="legend-dot weather"/>Weather</span><span><i className="legend-dot" style={{background:"#45c6a5"}}/>Camera</span></div></div>
            <div className="map-content"><RoadMap events={filteredEvents} cameras={cameras} selectedCameraId={selectedCameraId} onSelectCamera={(id) => {setSelectedCameraId(id); setSelected(null);}} showCameras={showCameras} selectedId={selected} onSelect={(id) => {setSelected(id); setSelectedCameraId(null);}} showHeatmap={showHeatmap} showRoads={showRoads}/>{selectedEvent && <div className="event-detail"><button aria-label="Close event details" className="detail-close" onClick={()=>setSelected(null)}><X size={15}/></button><div className={`event-category ${selectedEvent.category.toLowerCase()}`}>{categoryLabels[selectedEvent.category] ?? selectedEvent.category}</div><h3>{selectedEvent.title}</h3><p>{selectedEvent.description}</p><div className="detail-row"><span>Source</span><strong>{sources.find(s=>s.id===selectedEvent.sourceId)?.name}</strong></div><div className="detail-row"><span>Road</span><strong>{selectedEvent.roadName ?? "Not specified"}</strong></div><div className="detail-row"><span>Status</span><strong>{selectedEvent.status}</strong></div><div className="detail-demo">{selectedEvent.isDemo ? "Illustrative preview data · not a verified observation" : `Provider capture · ${new Date(selectedEvent.observedAt).toLocaleString()}`}</div></div>}{selectedCamera && <div className="event-detail camera-detail"><button aria-label="Close camera details" className="detail-close" onClick={() => setSelectedCameraId(null)}><X size={15}/></button><div className="event-category">DGT TRAFFIC CAMERA</div><h3>{selectedCamera.roadName ?? `Camera ${selectedCamera.externalId}`}</h3><Image src={selectedCamera.imageUrl} alt={`Current image from DGT camera ${selectedCamera.externalId}`} width={640} height={360} unoptimized style={{width:"100%",height:150,objectFit:"cover",borderRadius:5,background:"#101d2a",margin:"8px 0"}}/><div className="detail-row"><span>Camera ID</span><strong>{selectedCamera.externalId}</strong></div><div className="detail-row"><span>Road / PK</span><strong>{selectedCamera.roadName ?? "—"} · {selectedCamera.kilometerPoint ?? "—"}</strong></div><div className="detail-row"><span>Direction</span><strong>{selectedCamera.direction ?? "Not specified"}</strong></div><div className="detail-row"><span>Province code</span><strong>{selectedCamera.provinceCode ?? "Not specified"}</strong></div><div className="detail-row"><span>Catalogue date</span><strong>{selectedCamera.sourceDate ?? "Not supplied"}</strong></div><div className="detail-demo">Current JPEG snapshot · no image history retained · source date has no declared timezone</div></div>}
            </div>
            <div className="map-footer"><span><LocateFixed size={14}/> Global extent · preview centered on Southern Europe</span><span>{filteredEvents.length} {hasLiveCapture ? "provider events" : "illustrative records"} <span className="footer-divider">·</span> {cameras.length} imported cameras</span></div>
          </div> : <SectionPanel activeNav={activeNav}/>}
          <div className="bottom-grid"><div className="info-card"><div className="card-title"><Activity size={16}/> <strong>Data integrity principles</strong><span>CORE</span></div><div className="integrity-items"><div><CheckCircle2 size={15}/><span>Source provenance retained</span></div><div><CheckCircle2 size={15}/><span>Events separated from physical defects</span></div><div><CheckCircle2 size={15}/><span>Coverage gaps explicitly represented</span></div></div></div><div className="info-card coverage-card"><div className="card-title"><CloudRain size={16}/> <strong>Coverage overview</strong><span>NOT CONNECTED</span></div><p>Global data coverage will be calculated after source connectors are integrated. An empty map area must never imply that roads are problem-free.</p></div></div>
        </section>
      </div>
    </main>
  );
}

function formatAge(timestamp: string): string {
  const ageMinutes = Math.max(0, Math.floor((Date.now() - new Date(timestamp).getTime()) / 60_000));
  if (!Number.isFinite(ageMinutes)) return "—";
  if (ageMinutes < 1) return "<1m";
  if (ageMinutes < 60) return `${ageMinutes}m`;
  const hours = Math.floor(ageMinutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function Metric({icon,label,value,delta,tone}: {icon: React.ReactNode;label:string;value:string;delta:string;tone:string}) {
  return <div className="metric-card"><div className={`metric-icon ${tone}`}>{icon}</div><div className="metric-label">{label}</div><div className="metric-value">{value}</div><div className="metric-delta">{delta}</div></div>;
}

function SectionPanel({activeNav}: {activeNav:string}) {
  if (activeNav === "sources") return <div className="section-card"><div className="section-card-heading"><div><div className="eyebrow">CONNECTOR REGISTRY</div><h2>Data sources</h2><p>Provider metadata and integration readiness.</p></div><span className="status-pill">0 CONNECTED</span></div><div className="source-list">{sources.map(source=><div className="source-row" key={source.id}><div className="source-icon"><Database size={17}/></div><div className="source-main"><strong>{source.name}</strong><span>{source.provider} · {source.coverage}</span><small>{source.description}</small></div><div className="source-meta"><span>{source.kind}</span><b className={`source-status ${source.status}`}>{source.status}</b></div></div>)}</div></div>;
  if (activeNav === "analytics") return <div className="section-card empty-analytics"><BarChart3 size={28}/><h2>Analytics workspace</h2><p>Aggregated metrics will become available once real source data is ingested and coverage quality can be measured. No synthetic KPI is presented as an operational result.</p><div className="analytics-chips"><span>Event density</span><span>Recurrence index</span><span>Historical trend</span><span>Source coverage</span></div></div>;
  return <div className="section-card empty-analytics"><Settings2 size={28}/><h2>Platform settings</h2><p>Connector credentials, schedules and storage configuration will be managed here. Secrets must be supplied through environment variables, never committed to the repository.</p></div>;
}
