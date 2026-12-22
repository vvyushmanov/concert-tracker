import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { addCountry, addedMessage, UnknownCountryError } from '@/lib/addCountry';

/** Adding or removing a country changes it for everyone: admins only. */
async function forbidUnlessAdmin(): Promise<NextResponse | null> {
  const session = await auth();
  if (!session || session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  return null;
}

/**
 * GET /api/settings/countries
 * All countries, by name
 */
export async function GET() {
  try {
    const countries = await prisma.country.findMany({
      orderBy: { name: 'asc' }
    });
    
    return NextResponse.json(countries);
  } catch (error) {
    console.error('Error fetching countries:', error);
    return NextResponse.json(
      { error: 'Failed to fetch countries' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/settings/countries
 * Remove a country if it has no related records
 */
export async function DELETE(request: NextRequest) {
  const forbidden = await forbidUnlessAdmin();
  if (forbidden) return forbidden;
  try {
    const { id } = await request.json();

    if (!id) {
      return NextResponse.json(
        { error: 'Country id is required' },
        { status: 400 }
      );
    }

    const countryId = typeof id === 'string' ? parseInt(id, 10) : id;
    if (Number.isNaN(countryId)) {
      return NextResponse.json(
        { error: 'Invalid country id' },
        { status: 400 }
      );
    }

    const country = await prisma.country.findUnique({
      where: { id: countryId }
    });

    if (!country) {
      return NextResponse.json(
        { error: 'Country not found' },
        { status: 404 }
      );
    }

    const [concertCount, mappingCount] = await Promise.all([
      prisma.concert.count({ where: { countryId } }),
      prisma.cityMapping.count({ where: { countryId } })
    ]);

    if (concertCount > 0 || mappingCount > 0) {
      return NextResponse.json(
        {
          error: 'Country is in use by existing records.'
        },
        { status: 400 }
      );
    }

    await prisma.country.delete({ where: { id: countryId } });

    return NextResponse.json({
      success: true,
      message: `Country ${country.name} removed`
    });
  } catch (error) {
    console.error('Error deleting country:', error);
    return NextResponse.json(
      { error: 'Failed to delete country' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/settings/countries
 * Add a country by name or ISO code
 */
export async function POST(request: NextRequest) {
  const forbidden = await forbidUnlessAdmin();
  if (forbidden) return forbidden;
  try {
    const { input } = await request.json();
    
    if (!input || typeof input !== 'string') {
      return NextResponse.json(
        { error: 'Country name or code is required' },
        { status: 400 }
      );
    }
    
    const added = await addCountry(input);
    return NextResponse.json({ success: true, country: added.country, message: addedMessage(added) });
  } catch (error) {
    if (error instanceof UnknownCountryError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error('Error adding country:', error);
    return NextResponse.json(
      { error: 'Failed to add country' },
      { status: 500 }
    );
  }
}
