'use client';

/** The cities of a trip on a map (#216), in their order. The ways from home and back leave it as dashed lines; a friend's home is nobody's business (#221). */
import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { MAP_CREDITS } from '@/app/components/mapCredits';
import type { Place } from '@/lib/distance';
import type { City } from '@/lib/trips/rides';

const RED = '#b91c1c';
type Spot = Pick<City, 'key' | 'name' | 'lat' | 'lon'>;

export default function RouteMap({ cities, home }: { cities: Spot[]; home: Place | null }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<{ map: L.Map; route: L.LayerGroup } | null>(null);

  useEffect(() => {
    // One finger scrolls the page, and so does the wheel: the buttons and two fingers move the map.
    const m = L.map(box.current!, { scrollWheelZoom: false, dragging: !L.Browser.mobile, zoomSnap: 0.5 }).setView([50, 12], 4);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: MAP_CREDITS, maxZoom: 19 }).addTo(m);
    map.current = { map: m, route: L.layerGroup().addTo(m) };
    const resize = new ResizeObserver(() => m.invalidateSize());
    resize.observe(box.current!);
    return () => {
      resize.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  // The same cities again, after a change that keeps them, leave the map as the user moved it
  const key = JSON.stringify([cities, home]);
  useEffect(() => {
    const { map: m, route } = map.current!;
    const [cities, home] = JSON.parse(key) as [Spot[], Place | null];
    route.clearLayers();
    if (cities.length === 0) return;
    const at = cities.map((c): L.LatLngTuple => [c.lat, c.lon]);
    if (home) for (const end of [at[0], at[at.length - 1]]) L.polyline([[home.lat, home.lon], end], { color: '#4b5563', weight: 2, dashArray: '4 7', interactive: false }).addTo(route);
    L.polyline(at, { color: RED, weight: 4, interactive: false }).addTo(route);
    const once = new Map(cities.map((c) => [c.key, c]));
    once.forEach((c) => {
      const name = document.createElement('span'); // a string would be read as HTML
      name.textContent = c.name;
      L.circleMarker([c.lat, c.lon], { radius: 7, color: '#fff', weight: 2, fillColor: RED, fillOpacity: 1, interactive: false })
        .bindTooltip(name, { permanent: true, direction: 'top', offset: [0, -6] })
        .addTo(route);
    });
    m.fitBounds(L.latLngBounds(at), { padding: [48, 48], maxZoom: 7, animate: false });
  }, [key]);

  // `isolate`: Leaflet's layers have z-indexes up to 1000, over the bars and the menus
  return <div ref={box} role="region" aria-label={`Map of the route: ${cities.map((c) => c.name).join(', ')}`} className="isolate h-64 w-full rounded-xl lg:h-72" />;
}
