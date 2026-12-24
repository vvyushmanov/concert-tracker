/**
 * How far a concert is from the user's home city (#38): straight-line distance
 * and a rough flight time. Pure functions, no React, no database. Real travel
 * time with connections is #39.
 */

export interface Place {
  /** As shown: "Lisbon, Portugal". */
  name: string;
  lat: number;
  lon: number;
}

/** An airport the user departs from (#39). */
export interface Departure {
  /** IATA code: "LIS". */
  code: string;
  /** "Lisbon", or the airport's own name where a city has several. */
  city: string;
  name: string;
  country: string;
}

/** What the page needs to know about the user's home. */
export interface HomeInfo {
  home: Place | null;
  /** "Closer to home" is a flight of at most this many hours: isCloser() (lib/closer.ts). */
  nearHours: number;
  /** Where the user departs from: their own list, or a suggestion from the home city. */
  departures: Departure[];
  departuresSuggested: boolean;
}

export const DEFAULT_NEAR_HOURS = 4;
/** The thresholds the settings offer. */
export const NEAR_HOURS_OPTIONS = [2, 3, 4, 5, 6, 8, 10] as const;

/** Taxi, climb and descent, in hours, on top of the cruise. */
const FLIGHT_FIXED_HOURS = 0.75;
const CRUISE_KM_PER_HOUR = 700;
/** Closer than this, nobody flies: only the km are shown. */
export const NO_FLIGHT_KM = 150;
/** Closer than this it is the home city itself (city coordinates are of its centre). */
const HOME_KM = 10;

const EARTH_RADIUS_KM = 6371;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in km. */
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Distance from home to a city, or null when either has no coordinates. */
export function distanceFromHome(
  home: Place | null,
  city: { latitude?: number | null; longitude?: number | null } | null | undefined
): number | null {
  if (!home || city?.latitude == null || city.longitude == null) return null;
  return Math.round(distanceKm(home, { lat: city.latitude, lon: city.longitude }));
}

export function flightHours(km: number): number {
  return FLIGHT_FIXED_HOURS + km / CRUISE_KM_PER_HOUR;
}

/** The distance a flight of `hours` covers, for "about 2,300 km". */
export function kmForHours(hours: number): number {
  return Math.max(0, (hours - FLIGHT_FIXED_HOURS) * CRUISE_KM_PER_HOUR);
}

/** By the distance alone. Compares the hours as shown, so a trip that reads "4.0 h" is within 4 h. */
export function isNear(km: number | null | undefined, nearHours: number): boolean {
  return km != null && Number(flightHours(km).toFixed(1)) <= nearHours;
}

/** "2,690 km", or "Home city". */
export function formatKm(km: number): string {
  return km < HOME_KM ? 'Home city' : `${Math.round(km).toLocaleString('en-US')} km`;
}

/** "about 2,300 km", without the "about". */
export const formatKmForHours = (hours: number): string => `${(Math.round(kmForHours(hours) / 100) * 100).toLocaleString('en-US')} km`;

/** The estimated flight, "4.6 h"; null where nobody would fly. */
export function formatFlight(km: number): string | null {
  return km < NO_FLIGHT_KM ? null : `${flightHours(km).toFixed(1)} h`;
}

/** The city alone, without region and country: "Lisbon". */
export function shortPlace(p: Place): string {
  return p.name.split(',')[0].trim();
}

/** What "closer to home" means for the user: "up to 4 h by plane or train from Lisbon". */
export const nearText = (nearHours: number, city: string): string => `up to ${nearHours} h by plane or train from ${city}`;

/** The same; null without a home city. */
export function nearHomeText({ home, nearHours }: Pick<HomeInfo, 'home' | 'nearHours'>): string | null {
  return home && nearText(nearHours, shortPlace(home));
}

/** A place as sent by the browser or stored in the settings; null when it isn't one. */
export function parsePlace(v: unknown): Place | null {
  if (!v || typeof v !== 'object') return null;
  const { name, lat, lon } = v as Record<string, unknown>;
  if (typeof name !== 'string' || !name.trim() || name.length > 200) return null;
  if (typeof lat !== 'number' || !(Math.abs(lat) <= 90)) return null;
  if (typeof lon !== 'number' || !(Math.abs(lon) <= 180)) return null;
  return { name: name.trim(), lat, lon };
}

export function isNearHours(v: unknown): v is number {
  return (NEAR_HOURS_OPTIONS as readonly unknown[]).includes(v);
}
