import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { airport, arrivalAirports } from '@/lib/flights/airports';
import { getHome } from '@/lib/homeCity';
import { prisma } from '@/lib/prisma';

const named = (a: { code: string; name: string } | null | undefined) => (a ? [{ code: a.code, name: a.name }] : []);

/** Which airports there are to choose from (#357): `?city=12` (CityNormalized.id) → `{ home: [{ code: 'LIS', name }], city: […] }`, the user's own and those near the city, the nearest first. */
export async function GET(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = new URL(request.url).searchParams.get('city') ?? '';
  if (!/^[1-9]\d{0,8}$/.test(id)) return NextResponse.json({ error: 'city is required' }, { status: 400 });
  const [{ departures }, city] = await Promise.all([
    getHome(parseInt(session.user.id)),
    prisma.cityMapping.findFirst({ where: { cityNormalizedId: Number(id), latitude: { not: null }, longitude: { not: null } }, orderBy: { id: 'asc' } }),
  ]);
  return NextResponse.json({ home: departures.flatMap((d) => named(airport(d.code))), city: city ? arrivalAirports({ lat: city.latitude!, lon: city.longitude! }).flatMap(named) : [] });
}
