/** The currencies a user has added to the list a price is entered with (#391), in UserSetting. Server only. */
import { prisma } from '@/lib/prisma';
import { retryWrite } from '@/lib/retryWrite';
import { MAX_OWN, parseCurrencies } from './currencies';

const KEY = 'CURRENCIES';

function read(value: string | undefined): string[] {
  try {
    return parseCurrencies(JSON.parse(value ?? '[]')) ?? [];
  } catch {
    return [];
  }
}
export const getOwnCurrencies = async (userId: number): Promise<string[]> =>
  read((await prisma.userSetting.findUnique({ where: { userId_key: { userId, key: KEY } } }))?.value);

/** One more, or one less → the list as it is now. One at a time: two open pages don't take each other's away. */
export function changeOwnCurrency(userId: number, currency: string, isOwn: boolean): Promise<string[]> {
  const where = { userId_key: { userId, key: KEY } };
  return retryWrite(() => prisma.$transaction(async (tx) => {
    const old = read((await tx.userSetting.findUnique({ where }))?.value);
    const next = [...old.filter((c) => c !== currency), ...(isOwn ? [currency] : [])].slice(-MAX_OWN);
    const now = Math.floor(Date.now() / 1000);
    const value = JSON.stringify(next);
    await tx.userSetting.upsert({ where, update: { value, updatedAt: now }, create: { userId, key: KEY, value, valueType: 'json', createdAt: now, updatedAt: now } });
    return next;
  }));
}
