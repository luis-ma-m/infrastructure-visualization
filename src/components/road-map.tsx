"use client";

import { useEffect, useRef } from "react";
import maplibregl, { type Map as MapLibreMap } from "maplibre-gl";
import type { RoadEvent } from "@/lib/types";

type Props = {
  events: RoadEvent[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  showHeatmap: boolean;
  showRoads: boolean;
};

const styleUrl = process.env.NEXT_PUBLIC_MAP_STYLE_URL || "https://demotiles.maplibre.org/style.json";

export function RoadMap({ events, selectedId, onSelect, showHeatmap, showRoads }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const onSelectRef = useRef(onSelect);

  useEffect(() => { onSelectRef.current = onSelect; }, [onSelect]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: styleUrl,
      center: [2, 38],
      zoom: 4.1,
      minZoom: 1.5,
      maxZoom: 18,
      attributionControl: true
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    map.on("load", () => {
      if (!map.getSource("road-events")) {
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
      }
    });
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
      const source = map.getSource("road-events") as maplibregl.GeoJSONSource | undefined;
      if (!source) return;
      source.setData({
        type: "FeatureCollection",
        features: events.map((event) => ({
          type: "Feature" as const,
          id: event.id,
          geometry: { type: "Point" as const, coordinates: [event.longitude, event.latitude] },
          properties: { id: event.id, category: event.category, selected: event.id === selectedId }
        }))
      });
      if (map.getLayer("road-event-points")) {
        map.setPaintProperty("road-event-points", "circle-radius", [
          "case", ["==", ["get", "id"], selectedId ?? ""], 9, ["interpolate", ["linear"], ["zoom"], 2, 3.5, 10, 6]
        ]);
      }
      if (map.getLayer("road-event-halo")) {
        map.setPaintProperty("road-event-halo", "visibility", showHeatmap ? "visible" : "none");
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
  }, [events, selectedId, showHeatmap, showRoads]);

  return <div ref={containerRef} className="map-canvas" aria-label="Interactive road intelligence map" />;
}
