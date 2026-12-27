import { auth } from '@/auth';
import { prisma } from '@/lib/prisma';
import { idFrom, jsonFrom } from '@/lib/requestInput';
import { searchSoon } from '@/lib/concertSearch/soon';
import { newCountries } from '@/lib/newCountries';
import { addCountry, addedMessage, UnknownCountryError } from '@/lib/addCountry';

/** Their codes. Only a remark: the list and the change are good without it. */
const comingTo = async (userId: number) => new Set((await newCountries(userId).catch((e) => (console.error('[countries]', e), []))).map((c) => c.code));

/**
 * GET /api/settings/user-countries
 * Get all countries with user's active status. `coming`: on their list, and no crawl has been there yet (#361)
 */
export async function GET() {
  const session = await auth();
  if (!session) return new Response('Unauthorized', { status: 401 });

  const userId = parseInt(session.user.id);

  try {
    // Get all countries with user's active status
    const [countries, coming] = await Promise.all([prisma.country.findMany({
      include: {
        userActiveCountries: {
          where: { userId },
          select: { id: true }
        }
      },
      orderBy: [
        { name: 'asc' }
      ]
    }), comingTo(userId)]);

    // Transform to include userActive flag
    const countriesWithUserStatus = countries.map(country => ({
      id: country.id,
      name: country.name,
      code: country.code,
      userActive: country.userActiveCountries.length > 0,
      coming: coming.has(country.code),
      createdAt: country.createdAt,
      updatedAt: country.updatedAt
    }));

    return Response.json(countriesWithUserStatus);
  } catch (error) {
    console.error('Error fetching user countries:', error);
    return Response.json({ error: 'Failed to fetch countries' }, { status: 500 });
  }
}

/**
 * POST /api/settings/user-countries
 * Put a country on the user's list, creating it if it is new (any user can)
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return new Response('Unauthorized', { status: 401 });

  const userId = parseInt(session.user.id);

  try {
    const { input } = (await jsonFrom(request)) ?? {};
    
    if (!input || typeof input !== 'string') {
      return Response.json({ error: 'Country name or code is required' }, { status: 400 });
    }
    
    const added = await addCountry(input, userId);
    void searchSoon();
    return Response.json({ success: true, country: { ...added.country, userActive: true, coming: (await comingTo(userId)).has(added.country.code) }, message: addedMessage(added) });
  } catch (error) {
    if (error instanceof UnknownCountryError) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    console.error('Error adding country:', error);
    return Response.json({ error: 'Failed to add country' }, { status: 500 });
  }
}

/**
 * PATCH /api/settings/user-countries
 * Toggle user's active status for a country. Answers `coming`, as GET does
 */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return new Response('Unauthorized', { status: 401 });

  const userId = parseInt(session.user.id);

  try {
    const { countryId: asked, userActive } = (await jsonFrom(request)) ?? {};
    const countryId = idFrom(asked);
    if (countryId === null || typeof userActive !== 'boolean') {
      return Response.json({ error: 'countryId and userActive are required' }, { status: 400 });
    }
    const country = await prisma.country.findUnique({ where: { id: countryId }, select: { code: true } });
    if (!country) {
      return Response.json({ error: 'Country not found' }, { status: 404 });
    }

    const now = Math.floor(Date.now() / 1000);

    if (userActive) {
      // Add to user's active countries
      await prisma.userActiveCountry.upsert({
        where: {
          userId_countryId: { userId, countryId }
        },
        create: {
          userId,
          countryId,
          createdAt: now
        },
        update: {} // Already exists
      });
      void searchSoon();
    } else {
      // Remove from user's active countries
      await prisma.userActiveCountry.deleteMany({
        where: {
          userId,
          countryId
        }
      });
    }

    return Response.json({ success: true, coming: userActive && (await comingTo(userId)).has(country.code) });
  } catch (error) {
    console.error('Error updating user country:', error);
    return Response.json({ error: 'Failed to update country' }, { status: 500 });
  }
}

/**
 * DELETE /api/settings/user-countries
 * Delete a country (admin only)
 */
export async function DELETE(request: Request) {
  const session = await auth();
  if (!session || session.user.role !== 'ADMIN') {
    return new Response('Forbidden', { status: 403 });
  }

  try {
    const countryId = idFrom((await jsonFrom(request))?.id);
    if (countryId === null) {
      return Response.json({ error: 'Country id is required' }, { status: 400 });
    }

    const country = await prisma.country.findUnique({
      where: { id: countryId }
    });

    if (!country) {
      return Response.json({ error: 'Country not found' }, { status: 404 });
    }

    const [concertCount, mappingCount, userActiveCount] = await Promise.all([
      prisma.concert.count({ where: { countryId } }),
      prisma.cityMapping.count({ where: { countryId } }),
      prisma.userActiveCountry.count({ where: { countryId } })
    ]);

    if (concertCount > 0 || mappingCount > 0) {
      return Response.json({
        error: 'Country is in use by existing records. Cannot delete.'
      }, { status: 400 });
    }

    // Delete user active country records first (if any)
    if (userActiveCount > 0) {
      await prisma.userActiveCountry.deleteMany({ where: { countryId } });
    }

    await prisma.country.delete({ where: { id: countryId } });

    return Response.json({
      success: true,
      message: `Country ${country.name} deleted`
    });
  } catch (error) {
    console.error('Error deleting country:', error);
    return Response.json({ error: 'Failed to delete country' }, { status: 500 });
  }
}
