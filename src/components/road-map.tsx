"use client";

import { useEffect, useRef } from "react";
import maplibregl, { type Map as MapLibreMap } from "maplibre-gl";
import type { RoadEvent, RoadSegmentFeatureCollection } from "@/lib/types";

type Props = {
  events: RoadEvent[];
  roadSegments: RoadSegmentFeatureCollection;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onViewportChange: (bbox: string) => void;
  showHeatmap: boolean;
  showRoads: boolean;
};

const styleUrl = process.env.NEXT_PUBLIC_MAP_STYLE_URL || "https://demotiles.maplibre.org/style.json";

export function RoadMap({ events, roadSegments, selectedId, onSelect, onViewportChange, showHeatmap, showRoads }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const onSelectRef = useRef(onSelect);
  const onViewportChangeRef = useRef(onViewportChange);

  useEffect(() => { onSelectRef.current = onSelect; }, [onSelect]);
  useEffect(() => { onViewportChangeRef.current = onViewportChange; }, [onViewportChange]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: styleUrl,
      center: [0, 25],
      zoom: 1.8,
      minZoom: 1.5,
      maxZoom: 18,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

    const emitViewport = () => {
      const bounds = map.getBounds();
      onViewportChangeRef.current([
        bounds.getWest().toFixed(5),
        bounds.getSouth().toFixed(5),
        bounds.getEast().toFixed(5),
        bounds.getNorth().toFixed(5)
      ].join(","));
    };

    map.on("load", () => {
      map.addSource("road-segments", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] }
      });
      map.addLayer({
        id: "road-segments-line",
        type: "line",
        source: "road-segments",
        layout: { visibility: showRoads ? "visible" : "none" },
        paint: {
          "line-color": "#5b8db5",
          "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.5, 10, 2],
          "line-opacity": 0.72
        }
      });

      map.addSource("road-events", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] }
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
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#f2f6fa"
        }
      });
      map.on("click", "road-event-points", (event) => {
        const feature = event.features?.[0];
        const id = feature?.properties?.id;
        if (typeof id === "string") onSelectRef.current(id);
      });
      map.on("mouseenter", "road-event-points", () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", "road-event-points", () => { map.getCanvas().style.cursor = ""; });
      emitViewport();
    });
    map.on("moveend", emitViewport);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const update = () => {
      const roadSource = map.getSource("road-segments") as maplibregl.GeoJSONSource | undefined;
      const eventSource = map.getSource("road-events") as maplibregl.GeoJSONSource | undefined;
      if (!roadSource || !eventSource) return;

      roadSource.setData(roadSegments as never);
      eventSource.setData({
        type: "FeatureCollection",
        features: events
          .filter((event) => Number.isFinite(event.longitude) && Number.isFinite(event.latitude))
          .map((event) => ({
            type: "Feature" as const,
            id: event.id,
            geometry: { type: "Point" as const, coordinates: [event.longitude as number, event.latitude as number] },
            properties: { id: event.id, category: event.category, selected: event.id === selectedId }
          }))
      });
      if (map.getLayer("road-event-points")) {
        map.setPaintProperty("road-event-points", "circle-radius", [
          "case", ["==", ["get", "id"], selectedId ?? ""], 9, ["interpolate", ["linear"], ["zoom"], 2, 3.5, 10, 6]
        ]);
      }
      if (map.getLayer("road-event-halo")) {
        map.setLayoutProperty("road-event-halo", "visibility", showHeatmap ? "visible" : "none");
      }
      if (map.getLayer("road-segments-line")) {
        map.setLayoutProperty("road-segments-line", "visibility", showRoads ? "visible" : "none");
      }
      // Preserve basemap labels and contextual line layers while the imported road layer is toggled independently.
    };
    if (map.isStyleLoaded() && map.getSource("road-events")) update();
    else map.once("load", update);
  }, [events, roadSegments, selectedId, showHeatmap, showRoads]);

  return <div ref={containerRef} className="map-canvas" aria-label="Interactive road intelligence map" />;
}
