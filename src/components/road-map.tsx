"use client";

import { useEffect, useRef } from "react";
import maplibregl, { type Map as MapLibreMap } from "maplibre-gl";
import type { RoadEvent, RoadSegmentFeatureCollection, TrafficCamera } from "@/lib/types";

type Props = {
  events: RoadEvent[];
  territorialIndicators: { type: "FeatureCollection"; features: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: { areaCode: string; areaName: string; value: number; unit?: string | null; periodEnd?: string | null } }> };
  showTerritorialIndicators: boolean;
  showTerritorialValues: boolean;
  frenchAreas: { type: "FeatureCollection"; features: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: Record<string, unknown> }> };
  showFrenchAreas: boolean;
  frenchRoadSections: { type: "FeatureCollection"; features: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: Record<string, unknown> }> };
  roadSegments: RoadSegmentFeatureCollection;
  onViewportChange: (bbox: string) => void;
  cameras: TrafficCamera[];
  selectedCameraId: string | null;
  onSelectCamera: (id: string) => void;
  showCameras: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  showHeatmap: boolean;
  showRoads: boolean;
};

const mapTilerKey = process.env.NEXT_PUBLIC_MAPTILER_KEY;
const styleUrl = process.env.NEXT_PUBLIC_MAP_STYLE_URL || (mapTilerKey
  ? `https://api.maptiler.com/maps/streets-v2/style.json?key=${mapTilerKey}`
  : "https://tiles.openfreemap.org/styles/liberty");

export function RoadMap({ events, territorialIndicators, showTerritorialIndicators, showTerritorialValues, frenchAreas, showFrenchAreas, frenchRoadSections, roadSegments, onViewportChange, cameras, selectedCameraId, onSelectCamera, showCameras, selectedId, onSelect, showHeatmap, showRoads }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const onSelectRef = useRef(onSelect);
  const onSelectCameraRef = useRef(onSelectCamera);
  const onViewportChangeRef = useRef(onViewportChange);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  useEffect(() => { onSelectRef.current = onSelect; }, [onSelect]);
  useEffect(() => { onSelectCameraRef.current = onSelectCamera; }, [onSelectCamera]);
  useEffect(() => { onViewportChangeRef.current = onViewportChange; }, [onViewportChange]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: styleUrl,
      center: [2, 38],
      zoom: 4.1,
      minZoom: 1.5,
      maxZoom: 18,
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    if (typeof ResizeObserver !== "undefined" && containerRef.current) {
      resizeObserverRef.current = new ResizeObserver(() => map.resize());
      resizeObserverRef.current.observe(containerRef.current);
    }
    const emitViewport = () => {
      const bounds = map.getBounds();
      onViewportChangeRef.current([
        bounds.getWest().toFixed(5), bounds.getSouth().toFixed(5),
        bounds.getEast().toFixed(5), bounds.getNorth().toFixed(5)
      ].join(","));
    };
    map.on("load", () => {
      map.addSource("road-segments", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addSource("territorial-indicators", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addSource("france-administrative-areas", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addSource("france-road-conditions", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: "france-road-conditions-lines", type: "line", source: "france-road-conditions", paint: { "line-color": "#9a5c28", "line-width": 3, "line-opacity": 0.9 } });
      map.addLayer({ id: "france-administrative-areas-fill", type: "fill", source: "france-administrative-areas", paint: { "fill-color": "#4c63a8", "fill-opacity": 0.06, "fill-outline-color": "#4c63a8" } });
      map.addLayer({ id: "france-administrative-areas-outline", type: "line", source: "france-administrative-areas", paint: { "line-color": "#5268b0", "line-width": 1.15, "line-opacity": 0.75 } });
      map.addLayer({ id: "territorial-indicators-fill", type: "fill", source: "territorial-indicators", maxzoom: 7, paint: {
        "fill-color": ["case", ["==", ["get", "normalizedValue"], null], "#64748b", ["interpolate", ["linear"], ["to-number", ["get", "normalizedValue"], 0], 0, "#e5f5f9", 0.25, "#99d8c9", 0.5, "#2ca25f", 0.75, "#fdae61", 1, "#d7191c"]],
        "fill-opacity": 0.72, "fill-outline-color": "#f8fafc"
      }});
      map.addLayer({ id: "territorial-indicators-outline", type: "line", source: "territorial-indicators", maxzoom: 7, paint: { "line-color": "#f8fafc", "line-width": 1.15, "line-opacity": 0.9 } });
      map.addLayer({ id: "territorial-indicators-values", type: "symbol", source: "territorial-indicators", maxzoom: 7, layout: { "text-field": ["case", ["!=", ["get", "normalizedValue"], null], ["concat", ["to-string", ["round", ["*", ["to-number", ["get", "normalizedValue"], 0], 100]]], "%"], ""], "text-size": 11, "text-font": ["Open Sans Semibold", "Arial Unicode MS Bold"], "text-allow-overlap": false, "text-ignore-placement": false }, paint: { "text-color": "#17334b", "text-halo-color": "#ffffff", "text-halo-width": 1.5 } });
      map.on("click", "territorial-indicators-fill", (event) => {
        const feature = event.features?.[0];
        const properties = feature?.properties;
        if (!properties) return;
        const content = document.createElement("div");
        content.style.minWidth = "180px";
        const heading = document.createElement("strong");
        heading.textContent = String(properties.areaName ?? "Autonomous community");
        const value = document.createElement("div");
        value.style.marginTop = "6px";
        value.style.fontSize = "18px";
        value.style.fontWeight = "700";
        const numericValue = Number(properties.value);
        value.textContent = Number.isFinite(numericValue)
          ? numericValue.toLocaleString("en-GB", { maximumFractionDigits: 2 }) + " " + String(properties.unit ?? "")
          : "No data";
        const detail = document.createElement("small");
        detail.style.display = "block";
        detail.style.marginTop = "5px";
        detail.textContent = "Reference year: " + String(properties.year ?? "unknown");
        content.append(heading, value, detail);
        new maplibregl.Popup({ closeButton: true, closeOnClick: true })
          .setLngLat(event.lngLat).setDOMContent(content).addTo(map);
      });
      map.on("mouseenter", "territorial-indicators-fill", () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", "territorial-indicators-fill", () => { map.getCanvas().style.cursor = ""; });
      map.addLayer({
        id: "road-segments-line",
        type: "line",
        minzoom: 7,
        source: "road-segments",
        layout: { visibility: "visible" },
        paint: {
          "line-color": "#5b8db5",
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.5, 10, 2],
          "line-opacity": 0.72
        }
      });
      if (!map.getSource("road-events")) {
        map.addSource("road-events", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] }
        });
        map.addLayer({ id: "road-event-lines", type: "line", source: "road-events",
          filter: ["in", ["geometry-type"], ["literal", ["LineString", "MultiLineString"]]],
          paint: { "line-color": "#e8ac55", "line-width": 4, "line-opacity": 0.9 }
        });
        map.addLayer({
          id: "road-event-halo",
          type: "circle",
          source: "road-events",
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 2, 5, 10, 10],
            "circle-color": [
              "match", ["get", "category"],
              "ACCIDENT", "#ef7777", "ROADWORK", "#e8ac55",
              "WEATHER", "#5eafff", "ROAD_CLOSURE", "#bd8cff",
              "#45d6cf"
            ],
            "circle-opacity": 0.22,
            "circle-blur": 0.8
          }
        });
        map.addLayer({
          id: "road-event-points",
          type: "circle",
          source: "road-events",
          paint: {
            "circle-radius": ["interpolate", ["linear"], ["zoom"], 2, 3.5, 10, 6],
            "circle-color": [
              "match", ["get", "category"],
              "ACCIDENT", "#ef7777", "ROADWORK", "#e8ac55",
              "WEATHER", "#5eafff", "ROAD_CLOSURE", "#bd8cff",
              "#45d6cf"
            ],
            "circle-stroke-width": ["case", ["boolean", ["get", "selected"], false], 3, 1.5],
            "circle-stroke-color": ["case", ["boolean", ["get", "selected"], false], "#ffffff", "#f2f6fa"]
          }
        });
        map.on("click", "road-event-points", (event) => {
          const feature = event.features?.[0];
          const id = feature?.properties?.id;
          if (typeof id === "string") onSelectRef.current(id);
        });
        map.on("mouseenter", "road-event-points", () => { map.getCanvas().style.cursor = "pointer"; });
        map.on("mouseleave", "road-event-points", () => { map.getCanvas().style.cursor = ""; });
      }
      map.addSource("traffic-cameras", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] }
      });
      map.addLayer({
        id: "traffic-camera-points",
        type: "circle",
        source: "traffic-cameras",
        layout: { visibility: "visible" },
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 3.5, 12, 6],
          "circle-color": "#45c6a5",
          "circle-stroke-width": ["case", ["boolean", ["get", "selected"], false], 3, 1.5],
          "circle-stroke-color": ["case", ["boolean", ["get", "selected"], false], "#ffffff", "#e9fff8"]
        }
      });
      map.on("click", "traffic-camera-points", (event) => {
        const id = event.features?.[0]?.properties?.id;
        if (typeof id === "string") onSelectCameraRef.current(id);
      });
      map.on("mouseenter", "traffic-camera-points", () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", "traffic-camera-points", () => { map.getCanvas().style.cursor = ""; });
      emitViewport();
    });
    map.on("moveend", emitViewport);
    mapRef.current = map;
    return () => {
      resizeObserverRef.current?.disconnect();
      resizeObserverRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const update = () => {
      const source = map.getSource("road-events") as maplibregl.GeoJSONSource | undefined;
      const cameraSource = map.getSource("traffic-cameras") as maplibregl.GeoJSONSource | undefined;
      const roadSource = map.getSource("road-segments") as maplibregl.GeoJSONSource | undefined;
      const territorialSource = map.getSource("territorial-indicators") as maplibregl.GeoJSONSource | undefined;
      const franceAreasSource = map.getSource("france-administrative-areas") as maplibregl.GeoJSONSource | undefined;
      const franceConditionsSource = map.getSource("france-road-conditions") as maplibregl.GeoJSONSource | undefined;
      if (!source || !cameraSource || !roadSource || !territorialSource || !franceAreasSource || !franceConditionsSource) return;
      roadSource.setData(roadSegments as never);
      territorialSource.setData(territorialIndicators as never);
      franceAreasSource.setData(frenchAreas as never);
      franceConditionsSource.setData(frenchRoadSections as never);
      for (const layerId of ["territorial-indicators-fill", "territorial-indicators-outline"]) {
        if (map.getLayer(layerId)) map.setLayoutProperty(layerId, "visibility", showTerritorialIndicators ? "visible" : "none");
      }
      if (map.getLayer("territorial-indicators-values")) map.setLayoutProperty("territorial-indicators-values", "visibility", showTerritorialValues ? "visible" : "none");
      if (map.getLayer("france-administrative-areas-fill")) map.setLayoutProperty("france-administrative-areas-fill", "visibility", showFrenchAreas ? "visible" : "none");
      if (map.getLayer("france-administrative-areas-outline")) map.setLayoutProperty("france-administrative-areas-outline", "visibility", showFrenchAreas ? "visible" : "none");
      cameraSource.setData({
        type: "FeatureCollection",
        features: cameras.map((camera) => ({
          type: "Feature" as const,
          id: camera.externalId,
          geometry: { type: "Point" as const, coordinates: [camera.longitude, camera.latitude] },
          properties: { id: camera.externalId, selected: camera.externalId === selectedCameraId }
        }))
      });
      if (map.getLayer("traffic-camera-points")) {
        map.setLayoutProperty("traffic-camera-points", "visibility", showCameras ? "visible" : "none");
        // Keep zoom as the top-level expression. Selection is highlighted via the
        // data-driven stroke properties defined on the layer.
      }
      source.setData({
        type: "FeatureCollection",
        features: events.filter((event) => (event.geometry?.type && event.geometry.coordinates != null) || (Number.isFinite(event.longitude) && Number.isFinite(event.latitude))).map((event) => ({
          type: "Feature" as const,
          id: event.id,
          geometry: event.geometry?.type && event.geometry.coordinates != null ? event.geometry as GeoJSON.Geometry : { type: "Point" as const, coordinates: [event.longitude as number, event.latitude as number] },
          properties: { id: event.id, category: event.category, selected: event.id === selectedId }
        }))
      });
      // Selection is represented by a data-driven stroke, avoiding nested zoom
      // expressions (MapLibre only permits zoom at the top level of step/interpolate).
      if (map.getLayer("road-event-halo")) {
        map.setLayoutProperty("road-event-halo", "visibility", showHeatmap ? "visible" : "none");
      }
      // The basemap road visibility is controlled conservatively: keep labels and context visible.
      const styleLayers = map.getStyle().layers ?? [];
      for (const layer of styleLayers) {
        if (layer.type === "line" && /road|transportation/i.test(layer.id)) {
          map.setLayoutProperty(layer.id, "visibility", showRoads ? "visible" : "none");
        }
      }
    };
    if (map.isStyleLoaded()) update();
    else map.once("load", update);
  }, [events, territorialIndicators, showTerritorialIndicators, showTerritorialValues, frenchAreas, showFrenchAreas, frenchRoadSections, roadSegments, cameras, selectedCameraId, showCameras, selectedId, showHeatmap, showRoads]);

  return <div ref={containerRef} className="map-canvas" aria-label="Interactive road intelligence map" />;
}
