"use client";

import { useEffect, useRef } from "react";
import maplibregl, { type Map as MapLibreMap } from "maplibre-gl";
import type { RoadEvent, RoadSegmentFeatureCollection, TrafficCamera } from "@/lib/types";

type Props = {
  events: RoadEvent[];
  countryFilter: "ALL" | "ES" | "FR";
  territorialIndicators: { type: "FeatureCollection"; features: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: { areaCode: string; areaName: string; value: number; unit?: string | null; periodEnd?: string | null } }> };
  showTerritorialIndicators: boolean;
  showTerritorialValues: boolean;
  frenchAreas: { type: "FeatureCollection"; features: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: Record<string, unknown> }> };
  showFrenchAreas: boolean;
  frenchRoadSections: { type: "FeatureCollection"; features: Array<{ type: "Feature"; id?: string; geometry: unknown; properties: Record<string, unknown> }> };
  roadSegments: RoadSegmentFeatureCollection;
  onViewportChange: (bbox: string, zoom: number) => void;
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
type EventMapFeature = GeoJSON.Feature<GeoJSON.Geometry, { id: string; category: string; selected: boolean; roadName?: string; groupedEventIds?: string[] }>;

function normalizedRoadName(value: string | null | undefined) {
  return (value ?? "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function pointToSegmentDistanceMeters(point: number[], start: number[], end: number[]) {
  const scale = Math.cos((point[1] * Math.PI) / 180);
  const x = (longitude: number) => longitude * 111320 * scale;
  const y = (latitude: number) => latitude * 110540;
  const px = x(point[0]), py = y(point[1]), ax = x(start[0]), ay = y(start[1]), bx = x(end[0]), by = y(end[1]);
  const dx = bx - ax, dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function projectPointToRoad(point: number[], line: number[][]) {
  let bestDistance = Number.POSITIVE_INFINITY, bestAlong = 0, travelled = 0;
  for (let index = 1; index < line.length; index += 1) {
    const start = line[index - 1], end = line[index];
    const scale = Math.cos((point[1] * Math.PI) / 180);
    const dx = (end[0] - start[0]) * 111320 * scale, dy = (end[1] - start[1]) * 110540;
    const segmentLength = Math.hypot(dx, dy);
    const distance = pointToSegmentDistanceMeters(point, start, end);
    if (distance < bestDistance) {
      const px = point[0] * 111320 * scale, py = point[1] * 110540;
      const ax = start[0] * 111320 * scale, ay = start[1] * 110540;
      const t = segmentLength ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (segmentLength * segmentLength))) : 0;
      bestDistance = distance;
      bestAlong = travelled + t * segmentLength;
    }
    travelled += segmentLength;
  }
  return { distance: bestDistance, along: bestAlong };
}

function sliceRoadGeometry(line: number[][], from: number, to: number) {
  const output: number[][] = [];
  let travelled = 0;
  for (let index = 1; index < line.length; index += 1) {
    const start = line[index - 1], end = line[index];
    const scale = Math.cos((start[1] * Math.PI) / 180);
    const length = Math.hypot((end[0] - start[0]) * 111320 * scale, (end[1] - start[1]) * 110540);
    const segmentFrom = travelled, segmentTo = travelled + length;
    if (length > 0 && segmentTo >= from && segmentFrom <= to) {
      const t0 = Math.max(0, (from - segmentFrom) / length), t1 = Math.min(1, (to - segmentFrom) / length);
      const at = (t: number) => [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t];
      if (!output.length) output.push(at(t0));
      output.push(at(t1));
    }
    travelled = segmentTo;
  }
  return output.length >= 2 ? output : line;
}

function buildRoadEventFeatures(events: RoadEvent[], roadSegments: RoadSegmentFeatureCollection, selectedId: string | null): EventMapFeature[] {
  const groups = new Map<string, RoadEvent[]>();
  for (const event of events) {
    if ((event.geometry?.type && event.geometry.coordinates != null) || !Number.isFinite(event.longitude) || !Number.isFinite(event.latitude)) continue;
    const road = normalizedRoadName(event.roadName);
    if (!road) continue;
    const key = `${event.countryCode ?? ""}|${event.category}|${road}`;
    const group = groups.get(key) ?? [];
    group.push(event);
    groups.set(key, group);
  }
  const groupedIds = new Set<string>();
  const features: EventMapFeature[] = [];
  for (const group of groups.values()) {
    if (group.length < 3) continue;
    const road = normalizedRoadName(group[0].roadName);
    const candidates = roadSegments.features.filter((segment) => normalizedRoadName(segment.properties.roadName) === road)
      .flatMap((segment) => segment.geometry.type === "LineString" ? [{ line: segment.geometry.coordinates }] : segment.geometry.coordinates.map((line) => ({ line })))
      .map((candidate) => {
        const projected = group.map((event) => projectPointToRoad([event.longitude as number, event.latitude as number], candidate.line));
        return { ...candidate, projected, maximumDistance: Math.max(...projected.map((item) => item.distance)) };
      }).filter((candidate) => candidate.maximumDistance <= 300).sort((left, right) => left.maximumDistance - right.maximumDistance);
    const best = candidates[0];
    if (!best) continue;
    const from = Math.max(0, Math.min(...best.projected.map((item) => item.along)) - 250);
    const to = Math.max(...best.projected.map((item) => item.along)) + 250;
    const ids = group.map((event) => event.id);
    ids.forEach((id) => groupedIds.add(id));
    features.push({
      type: "Feature",
      id: `group:${ids.join("|")}` ,
      geometry: { type: "LineString", coordinates: sliceRoadGeometry(best.line, from, to) },
      properties: { id: selectedId && ids.includes(selectedId) ? selectedId : ids[0], category: group[0].category, roadName: group[0].roadName, selected: ids.includes(selectedId ?? ""), groupedEventIds: ids }
    });
  }
  for (const event of events) {
    if (groupedIds.has(event.id)) continue;
    if (!(event.geometry?.type && event.geometry.coordinates != null) && !(Number.isFinite(event.longitude) && Number.isFinite(event.latitude))) continue;
    features.push({
      type: "Feature", id: event.id,
      geometry: event.geometry?.type && event.geometry.coordinates != null ? event.geometry as GeoJSON.Geometry : { type: "Point", coordinates: [event.longitude as number, event.latitude as number] },
      properties: { id: event.id, category: event.category, roadName: event.roadName, selected: event.id === selectedId }
    });
  }
  return features;
}

export function RoadMap({ events, countryFilter, territorialIndicators, showTerritorialIndicators, showTerritorialValues, frenchAreas, showFrenchAreas, frenchRoadSections, roadSegments, onViewportChange, cameras, selectedCameraId, onSelectCamera, showCameras, selectedId, onSelect, showHeatmap, showRoads }: Props) {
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
    map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: "Réseau OSM : © les contributeurs d'OpenStreetMap sous licence ODbL · RRN : DGITM (Licence Ouverte 2.0)" }), "bottom-right");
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
      ].join(","), map.getZoom());
    };
    map.on("load", () => {
      map.addSource("road-segments", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addSource("territorial-indicators", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addSource("france-administrative-areas", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addSource("france-road-conditions", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({ id: "france-road-conditions-lines", type: "line", source: "france-road-conditions", paint: { "line-color": "#9a5c28", "line-width": 3, "line-opacity": 0.9 } });
      map.addLayer({ id: "france-administrative-areas-fill", type: "fill", source: "france-administrative-areas", filter: ["==", ["get", "level"], "REGION"], maxzoom: 6.5, paint: { "fill-color": "#4c63a8", "fill-opacity": 0.035, "fill-outline-color": "#4c63a8" } });
      map.addLayer({ id: "france-administrative-areas-outline", type: "line", source: "france-administrative-areas", filter: ["==", ["get", "level"], "REGION"], maxzoom: 6.5, paint: { "line-color": "#5268b0", "line-width": 1.5, "line-opacity": 0.85 } });
      map.addLayer({ id: "france-departments-fill", type: "fill", source: "france-administrative-areas", filter: ["==", ["get", "level"], "DEPARTMENT"], minzoom: 6.5, maxzoom: 9, paint: { "fill-color": "#4c63a8", "fill-opacity": 0.025, "fill-outline-color": "#4c63a8" } });
      map.addLayer({ id: "france-departments-outline", type: "line", source: "france-administrative-areas", filter: ["==", ["get", "level"], "DEPARTMENT"], minzoom: 6.5, maxzoom: 9, paint: { "line-color": "#5268b0", "line-width": 1.1, "line-opacity": 0.75 } });
      map.addLayer({ id: "france-communes-fill", type: "fill", source: "france-administrative-areas", filter: ["==", ["get", "level"], "COMMUNE"], minzoom: 9, paint: { "fill-color": "#4c63a8", "fill-opacity": 0.018, "fill-outline-color": "#4c63a8" } });
      map.addLayer({ id: "france-communes-outline", type: "line", source: "france-administrative-areas", filter: ["==", ["get", "level"], "COMMUNE"], minzoom: 9, paint: { "line-color": "#5268b0", "line-width": 0.65, "line-opacity": 0.65 } });
      const fitAdministrativeFeature = (feature: GeoJSON.Feature | undefined) => {
        if (!feature) return;
        const geometry = feature.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
        const bounds = new maplibregl.LngLatBounds();
        const visit = (coordinates: unknown) => {
          if (!Array.isArray(coordinates)) return;
          if (typeof coordinates[0] === "number" && typeof coordinates[1] === "number") { bounds.extend([coordinates[0], coordinates[1]]); return; }
          coordinates.forEach(visit);
        };
        visit(geometry.coordinates);
        if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 48, maxZoom: feature.properties?.level === "REGION" ? 7 : feature.properties?.level === "DEPARTMENT" ? 10 : 13, duration: 750 });
      };
      for (const layerId of ["france-administrative-areas-fill", "france-departments-fill", "france-communes-fill"]) {
        map.on("click", layerId, (event) => fitAdministrativeFeature(event.features?.[0]));
        map.on("mouseenter", layerId, () => { map.getCanvas().style.cursor = "pointer"; });
        map.on("mouseleave", layerId, () => { map.getCanvas().style.cursor = ""; });
      }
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
    if (countryFilter === "FR") map.flyTo({ center: [2.4, 46.5], zoom: 5.2, duration: 900 });
    else if (countryFilter === "ES") map.flyTo({ center: [-3.7, 40.2], zoom: 5.2, duration: 900 });
    else map.flyTo({ center: [2, 38], zoom: 4.1, duration: 900 });
  }, [countryFilter]);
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
      for (const layerId of ["france-administrative-areas-fill", "france-administrative-areas-outline", "france-departments-fill", "france-departments-outline", "france-communes-fill", "france-communes-outline"]) {
        if (map.getLayer(layerId)) map.setLayoutProperty(layerId, "visibility", showFrenchAreas ? "visible" : "none");
      }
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
        features: buildRoadEventFeatures(events, roadSegments, selectedId)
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
