"use client";

import { useEffect, useMemo, useState } from "react";
import { BarChart3, Database, RefreshCw } from "lucide-react";

type Dataset = {
  id: string; name: string; description: string; sourceName: string;
  sourceUrl: string | null; licenseName: string | null; geographicLevel: string | null;
  status: string; observationCount: number; periodStart: number | null;
  periodEnd: number | null; unit: string | null; indicators: string[] | null;
};
type Observation = {
  indicatorCode: string; geographicLevel: string; areaCode: string; areaName: string;
  year: number; value: number; unit: string; dimensions: Record<string, string | number>;
  sourceRowReference: string | null;
};

const dimensionLabels: Record<string, string> = {
  severity: "Gravedad", network_scope: "Ámbito de red", ownership: "Titularidad",
  victim_indicator: "Tipo de víctima", series: "Serie", road_type: "Tipo de carretera", mode: "Modo"
};

export function SpainIndicatorsPanel() {
  const [datasets, setDatasets] = useState<Dataset[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [observations, setObservations] = useState<Observation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [areaFilter, setAreaFilter] = useState("ALL");
  const [dimensionFilter, setDimensionFilter] = useState("ALL");

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/v1/indicators", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("No se pudo cargar el catálogo de indicadores.");
        return response.json() as Promise<{ data: Dataset[] }>;
      })
      .then((payload) => {
        setDatasets(payload.data ?? []);
        setSelectedId((current) => current || payload.data?.[0]?.id || "");
        setError("");
      })
      .catch((cause) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Error de catálogo."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    setLoading(true);
    fetch("/api/v1/indicators/series?datasetId=" + encodeURIComponent(selectedId), { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("No se pudo cargar la serie histórica.");
        return response.json() as Promise<{ data: Observation[] }>;
      })
      .then((payload) => { setObservations(payload.data ?? []); setAreaFilter("ALL"); setDimensionFilter("ALL"); setError(""); })
      .catch((cause) => { if (!controller.signal.aborted) { setObservations([]); setError(cause instanceof Error ? cause.message : "Error de datos."); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [selectedId]);

  const dataset = datasets.find((item) => item.id === selectedId);
  const areaOptions = useMemo(() => [...new Set(observations.map((item) => item.areaName))].sort(), [observations]);
  const dimensionKey = useMemo(() => {
    const first = observations.find((item) => Object.keys(item.dimensions ?? {}).length);
    return first ? Object.keys(first.dimensions)[0] : "";
  }, [observations]);
  const dimensionOptions = useMemo(() => dimensionKey ? [...new Set(observations.map((item) => String(item.dimensions?.[dimensionKey] ?? "")))].filter(Boolean).sort() : [], [observations, dimensionKey]);
  const filtered = observations.filter((item) =>
    (areaFilter === "ALL" || item.areaName === areaFilter) &&
    (dimensionFilter === "ALL" || String(item.dimensions?.[dimensionKey] ?? "") === dimensionFilter)
  );
  const latestYear = Math.max(0, ...filtered.map((item) => item.year));
  const latestCount = filtered.filter((item) => item.year === latestYear).length;

  return <section className="section-card" style={{display:"grid",gap:16}}>
    <div className="section-card-heading">
      <div><div className="eyebrow">SPAIN · STATIC DATASETS</div><h2>National infrastructure indicators</h2>
      <p>Eight source workbooks, normalized with their original periods, units, dimensions and source locators.</p></div>
      <span className="status-pill">{datasets.length} DATASETS</span>
    </div>
    {error && <div role="alert" style={{padding:12,border:"1px solid #7d4141",borderRadius:6,color:"#ffaaaa"}}>{error}</div>}
    <div style={{display:"grid",gridTemplateColumns:"minmax(220px,1fr) minmax(160px,.7fr) minmax(160px,.7fr)",gap:10}}>
      <label style={{display:"grid",gap:6,fontSize:11,color:"#9db0c1"}}>Dataset
        <select value={selectedId} onChange={(event) => setSelectedId(event.target.value)} disabled={datasets.length===0}>
          {datasets.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </label>
      <label style={{display:"grid",gap:6,fontSize:11,color:"#9db0c1"}}>Territory
        <select value={areaFilter} onChange={(event) => setAreaFilter(event.target.value)}>
          <option value="ALL">All territories</option>{areaOptions.map((area) => <option value={area} key={area}>{area}</option>)}
        </select>
      </label>
      <label style={{display:"grid",gap:6,fontSize:11,color:"#9db0c1"}}>{dimensionLabels[dimensionKey] ?? "Breakdown"}
        <select value={dimensionFilter} onChange={(event) => setDimensionFilter(event.target.value)} disabled={!dimensionOptions.length}>
          <option value="ALL">All categories</option>{dimensionOptions.map((value) => <option value={value} key={value}>{value}</option>)}
        </select>
      </label>
    </div>
    {dataset && <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:9}}>
      <div className="metric-card"><div className="metric-label">OBSERVATIONS</div><div className="metric-value">{dataset.observationCount.toLocaleString("es-ES")}</div><div className="metric-delta">Imported rows</div></div>
      <div className="metric-card"><div className="metric-label">COVERAGE</div><div className="metric-value">{dataset.periodStart ?? "—"}–{dataset.periodEnd ?? "—"}</div><div className="metric-delta">Reference years</div></div>
      <div className="metric-card"><div className="metric-label">LATEST PERIOD</div><div className="metric-value">{latestYear || "—"}</div><div className="metric-delta">{latestCount} observations in selected view</div></div>
      <div className="metric-card"><div className="metric-label">GEOGRAPHY</div><div className="metric-value" style={{fontSize:17}}>{dataset.geographicLevel === "AUTONOMOUS_COMMUNITY" ? "CCAA" : "National"}</div><div className="metric-delta">Source granularity</div></div>
    </div>}
    {loading ? <p style={{color:"#9db0c1"}}><RefreshCw size={14} style={{display:"inline",marginRight:6}}/>Loading indicator records…</p> :
      <div style={{overflowX:"auto"}}>
        <table style={{width:"100%",borderCollapse:"collapse",fontSize:12,textAlign:"left"}}>
          <thead><tr>{["Year","Territory","Indicator breakdown","Value","Unit","Source locator"].map((head) => <th key={head} style={{padding:"10px 8px",borderBottom:"1px solid #33475b",color:"#91a6b8",fontWeight:600}}>{head}</th>)}</tr></thead>
          <tbody>{filtered.map((item,index) => <tr key={item.indicatorCode+"-"+item.areaCode+"-"+item.year+"-"+JSON.stringify(item.dimensions)+"-"+index}>
            <td style={{padding:"9px 8px",borderBottom:"1px solid #243647",fontVariantNumeric:"tabular-nums"}}>{item.year}</td>
            <td style={{padding:"9px 8px",borderBottom:"1px solid #243647"}}>{item.areaName}</td>
            <td style={{padding:"9px 8px",borderBottom:"1px solid #243647"}}>{Object.entries(item.dimensions ?? {}).map(([key, value]) => key + ": " + String(value)).join(" · ") || item.indicatorCode}</td>
            <td style={{padding:"9px 8px",borderBottom:"1px solid #243647",fontWeight:700,fontVariantNumeric:"tabular-nums"}}>{item.value.toLocaleString("es-ES",{maximumFractionDigits:2})}</td>
            <td style={{padding:"9px 8px",borderBottom:"1px solid #243647",color:"#9db0c1"}}>{item.unit}</td>
            <td style={{padding:"9px 8px",borderBottom:"1px solid #243647",color:"#8298aa"}}>{item.sourceRowReference ?? "Not supplied"}</td>
          </tr>)}
          {!filtered.length && <tr><td colSpan={6} style={{padding:20,color:"#9db0c1"}}>{observations.length ? "No rows match these filters." : "No imported observations. Run the static dataset importer after applying migrations 0011–0012."}</td></tr>}
          </tbody>
        </table>
      </div>}
    <div style={{display:"flex",alignItems:"center",gap:8,color:"#8399aa",fontSize:10}}>
      <Database size={13}/><span>Source: {dataset?.sourceName || "Source metadata pending"} · Licence: {dataset?.licenseName || "See original workbook"} · {dataset?.sourceUrl || "Source URL metadata not yet configured"}</span>
    </div>
    <div style={{fontSize:10,color:"#8fa1b2"}}><BarChart3 size={13} style={{display:"inline",marginRight:5}}/>National-only series are intentionally not drawn as territorial or road-level measurements.</div>
  </section>;
}
