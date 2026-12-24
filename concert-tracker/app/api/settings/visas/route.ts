import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { jsonFrom } from '@/lib/requestInput';
import { deleteVisas, parseVisas, setVisas, visaPage } from '@/lib/trips/visaSettings';

export const dynamic = 'force-dynamic';

const userOf = async (): Promise<number | null> => {
  const session = await auth();
  return session && parseInt(session.user.id);
};
const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

/** The user's own passport and visas (#219), with what the rules say for it: a VisaPage. Each of the three answers with it. */
export async function GET() {
  const userId = await userOf();
  return userId === null ? unauthorized() : NextResponse.json(await visaPage(userId));
}

/** `{ passport, own }`, all of it. */
export async function PUT(request: Request) {
  const userId = await userOf();
  if (userId === null) return unauthorized();
  const visas = parseVisas(await jsonFrom(request));
  if (!visas) return NextResponse.json({ error: 'No such passport or visas' }, { status: 400 }); // without what was sent: it is nobody's business
  await setVisas(userId, visas);
  return NextResponse.json(await visaPage(userId));
}

/** Nothing of it is left. */
export async function DELETE() {
  const userId = await userOf();
  if (userId === null) return unauthorized();
  await deleteVisas(userId);
  return NextResponse.json(await visaPage(userId));
}
