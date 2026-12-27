import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { CURRENCIES } from '@/lib/currencies';
import { changeOwnCurrency, getOwnCurrencies } from '@/lib/ownCurrencies';

export const dynamic = 'force-dynamic';

/** The currencies the user has added to those a price can be entered in (#391): `{ currencies: ["PLN"] }`. */
export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  return NextResponse.json({ currencies: await getOwnCurrencies(parseInt(session.user.id)) });
}

/** One of them more or less, `{ currency: "PLN", own: true }`. Answers with the list as it is then. */
export async function PATCH(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!CURRENCIES.includes(body?.currency) || typeof body.own !== 'boolean') return NextResponse.json({ error: 'Send a currency, and whether it is one of yours' }, { status: 400 });
  return NextResponse.json({ currencies: await changeOwnCurrency(parseInt(session.user.id), body.currency, body.own) });
}
