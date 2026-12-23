/** Artists' photos come with this server's own key (#181), in scripts/services/artist_images.py. */
import type { PrismaClient } from '@prisma/client';

/** There is a new key: the next metadata run asks for those who have a release cover or nothing, and at once. */
export async function askForPhotosAgain(prisma: PrismaClient): Promise<void> {
  await prisma.providerCooldown.deleteMany({ where: { provider: 'spotify' } });
  await prisma.artist.updateMany({
    where: { spotifyId: { not: null }, imageCheckedAt: { not: null }, OR: [{ imageUrl: null }, { imageSource: 'coverart' }] },
    data: { imageCheckedAt: null },
  });
}
