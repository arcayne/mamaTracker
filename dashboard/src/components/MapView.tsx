import "leaflet/dist/leaflet.css";
import { memo, useEffect, useMemo } from "react";
import { Circle, CircleMarker, MapContainer, Polyline, TileLayer, useMap } from "react-leaflet";

export interface MapPoint {
  id: string;
  lat: number;
  lon: number;
  accuracy_m: number | null;
  fresh: boolean;
}

interface Props {
  /** Oldest first. The last one is drawn as the current position. */
  points: MapPoint[];
  /** Draw every point and the line between them, and fit them all in view. */
  trail: boolean;
}

const BLUE = "#2563eb";
const GREY = "#6b7280";
const position = (p: MapPoint): [number, number] => [p.lat, p.lon];

// Constant objects: react-leaflet restyles a layer whenever it is handed a new options object.
const LINE = { color: BLUE, weight: 3 };
const DOT_FRESH = { color: BLUE, fillOpacity: 1 };
const DOT_OLD = { color: GREY, fillOpacity: 1 };
const ACCURACY = { color: BLUE, weight: 1, fillOpacity: 0.12 };
const HERE_FRESH = { color: "#ffffff", weight: 2, fillColor: BLUE, fillOpacity: 1 };
const HERE_OLD = { color: "#ffffff", weight: 2, fillColor: GREY, fillOpacity: 1 };

/** Moves the view when the points change, and leaves it alone otherwise so an admin can pan. */
function Follow({ points, trail }: Props) {
  const map = useMap();
  const last = points[points.length - 1];
  const key = `${trail}:${points.length}:${last.id}`;
  useEffect(() => {
    if (trail && points.length > 1) map.fitBounds(points.map(position), { padding: [24, 24] });
    else map.setView(position(last), Math.max(map.getZoom(), 16));
    // `key` stands for the points: the effect must not run on every render.
  }, [key]);
  return null;
}

/** Memoised: the clock ticks once a second above it, and a map must not redraw for that. */
export const MapView = memo(function MapView({ points, trail }: Props) {
  const positions = useMemo(() => points.map(position), [points]);
  if (points.length === 0) return <p className="card">No location to show.</p>;
  const last = points[points.length - 1];
  return (
    <MapContainer className="map" center={position(last)} zoom={16} preferCanvas>
      <TileLayer
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
        maxZoom={19}
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
      />
      {trail && <Polyline positions={positions} pathOptions={LINE} />}
      {trail && points.slice(0, -1).map((p) => (
        <CircleMarker key={p.id} center={position(p)} radius={3}
          pathOptions={p.fresh ? DOT_FRESH : DOT_OLD} />
      ))}
      {last.accuracy_m !== null && (
        <Circle center={position(last)} radius={last.accuracy_m} pathOptions={ACCURACY} />
      )}
      <CircleMarker center={position(last)} radius={8}
        pathOptions={last.fresh ? HERE_FRESH : HERE_OLD} />
      <Follow points={points} trail={trail} />
    </MapContainer>
  );
});
