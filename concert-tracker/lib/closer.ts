/** Which concerts are "closer to home" (#38, #39). Pure; the server decides, the pages are told. */
import { resolveCountry } from '@/lib/countryNames';
import { isNear, type HomeInfo, type Place } from '@/lib/distance';
import { shownHours, wayMinutes, type Flight } from '@/lib/flights/view';
import { rideHours, type City } from '@/lib/trips/rides';

/** The country of a home city: its name ends with it. Null: with none we know. */
export const homeCountry = (home: Place): string | null => resolveCountry(home.name.split(',').pop()!)?.code ?? null;

const HOME_KEY = -1;
/** The home city, for a ride from there. `country`: when its own isn't known. */
export const homeAsCity = (home: Place, country: string): City =>
  ({ ...home, key: HOME_KEY, country: homeCountry(home) ?? country, countryName: '' });

export interface PlaceFromHome {
  distanceKm: number | null;
  cityMapping: { latitude: number | null; longitude: number | null };
  countryObj: { code: string } | null;
}

/**
 * By the flight the concert shows, where one is known: a city with no direct flight can take longer
 * than one twice as far away. Or by the ride, if that is shorter: nobody changes planes for 250 km.
 * Without a flight by the distance alone.
 */
export function isCloser({ home, nearHours }: Pick<HomeInfo, 'home' | 'nearHours'>, c: PlaceFromHome, flight?: Pick<Flight, 'outMinutes' | 'backMinutes'> | null): boolean {
  const { latitude: lat, longitude: lon } = c.cityMapping;
  if (!home || c.distanceKm === null || lat === null || lon === null) return false;
  if (!flight) return isNear(c.distanceKm, nearHours);
  if (shownHours(wayMinutes(flight)) <= nearHours) return true;
  const country = c.countryObj?.code.toLowerCase() ?? '';
  return rideHours(homeAsCity(home, country), { key: 0, name: '', country, countryName: '', lat, lon }) <= nearHours;
}
