/** Artists' photos come with this server's own key (#181), in lib/metadata/images.ts. */
import type { PrismaClient } from '@prisma/client';
import { ASK_AGAIN } from '../metadata/askAgain';

/** There is a new key: the next metadata run asks for those who have a release cover or nothing, and at once. */
export async function askForPhotosAgain(prisma: PrismaClient): Promise<void> {
  await prisma.providerCooldown.deleteMany({ where: { provider: 'spotify' } });
  await prisma.artist.updateMany({
    where: { spotifyId: { not: null }, imageCheckedAt: { gt: ASK_AGAIN }, OR: [{ imageUrl: null }, { imageSource: 'coverart' }] },
    data: { imageCheckedAt: null },
  });
}

/** The photos there are, too: the next metadata runs ask for them, after those of artists without one. */
export async function askForNewerPhotos(prisma: PrismaClient): Promise<void> {
  await prisma.artist.updateMany({ where: { spotifyId: { not: null }, imageSource: 'spotify' }, data: { imageCheckedAt: ASK_AGAIN } });
}
