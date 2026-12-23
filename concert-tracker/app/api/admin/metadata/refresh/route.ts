import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { metadataRefreshState, refreshAllMetadata } from '@/lib/metadataJobs';

const isAdmin = async () => (await auth())?.user.role === 'ADMIN';
const refused = () => NextResponse.json({ error: 'Admin only' }, { status: 403 });

/** Admin only: MBIDs, Spotify IDs and images of all artists, in the background. Takes minutes to hours: GET says how far it is. */
export async function POST() {
  if (!(await isAdmin())) return refused();
  if (!refreshAllMetadata()) return NextResponse.json({ error: 'A metadata refresh is running already.' }, { status: 409 });
  return NextResponse.json({ started: true }, { status: 202 });
}

/** Whether one runs, how far it is, and how the last one ended (RefreshState). */
export async function GET() {
  if (!(await isAdmin())) return refused();
  return NextResponse.json(await metadataRefreshState());
}
