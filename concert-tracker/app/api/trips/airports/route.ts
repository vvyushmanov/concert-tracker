import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { pointOfCity } from '@/lib/cityGroups';
import { distanceKm } from '@/lib/distance';
import { airport, arrivalAirports } from '@/lib/flights/airports';
import { getHome } from '@/lib/homeCity';
import type { NamedAirport } from '@/lib/trips/airportPairs';

/** Which airports there are to choose from (#357): `?city=12` (CityNormalized.id) → `{ home: [{ code: 'LIS', name, km }], city: […] }`, the user's own and those near the city, the nearest first; `km` from home, or from the city. */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = new URL(request.url).searchParams.get('city') ?? '';
  if (!/^[1-9]\d{0,8}$/.test(id)) return NextResponse.json({ error: 'city is required' }, { status: 400 });
  const [{ home, departures }, city] = await Promise.all([
    getHome(parseInt(session.user.id)),
    pointOfCity(Number(id)),
  ]);
  const own = departures.flatMap((d): NamedAirport[] => {
    const a = airport(d.code);
    return a && home ? [{ code: a.code, name: a.name, km: Math.round(distanceKm(home, a)) }] : [];
  });
  return NextResponse.json({ home: own.sort((a, b) => a.km - b.km), city: city ? arrivalAirports(city).map(({ code, name, km }): NamedAirport => ({ code, name, km })) : [] });
}
