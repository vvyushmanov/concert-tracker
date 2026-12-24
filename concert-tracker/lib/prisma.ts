import { PrismaClient } from '@prisma/client'

/** On globalThis: the routes, the pages, the proxy and the start-up hook are separate bundles, and each client has connections of its own. */
const shared = globalThis as unknown as { prisma?: PrismaClient }

export const prisma = (shared.prisma ??= new PrismaClient())
