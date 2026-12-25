/**
 * What a search has found of one artist (#344), and our own check has seen on a page (lib/pageCheck) → its concert, in
 * the caller's transaction.
 *
 * A search has no numbers. The next answer about the same evening is known by the artist, the days and the place, as
 * findEvening() (lib/sameEvening.ts) compares them, and so is the concert it belongs to: one of the crawl, one that was
 * found for another artist, or a new one.
 *
 * The answers of two weeks differ, though nothing has changed: every third concert of one answer was missing from the
 * next (#342), and so are venues and support acts. So nothing is taken back because an answer doesn't have it: not the
 * concert, and nothing it was known to be. Only `dropped` does: our own check has seen that the page has it no more.
 */
import type { CityMapping, Prisma } from '@prisma/client';
import { UnknownCountryError } from '@/lib/addCountry';
import { concertDayKey } from '@/lib/concertDates';
import { isNear, type Found } from '@/lib/sameEvening';
import { fold } from '@/lib/sameShow';
import { cityOf, leftTown } from './city';
import { eveningOf, FOUND, foundBy, foundId, placeOf, rowOf, shownAs, showsBetween, type Shown } from './evenings';
import { storedJson, type FoundRecord } from './record';
import { artistNamed, newConcert, retell, toldBy, WITH_SOURCES, type Fate, type SourceRow, type StoredConcert, type Written } from './retell';
import { keepKnown, readSaid, saidBy, storeSaid, without, type Said, type StoredSaid } from './said';

type Tx = Prisma.TransactionClient;
type Row = SourceRow & { concert: StoredConcert };

export async function writeFound(tx: Tx, record: FoundRecord, now: number, done: Written): Promise<void> {
  done.brought = { tellSince: record.tell_since ?? null };
  done.fate = await write(tx, record, now, done);
  if (record.claim === undefined) return;
  const { changed, ...fate } = done.fate;
  // Once: a page that is stored again after a restart finds its own concert
  await tx.searchClaim.updateMany({ where: { id: record.claim, storedAt: null }, data: { ...fate, changed: changed.join(',').slice(0, 255) || null, dry: false, storedAt: Math.floor(Date.now() / 1000) } });
}

async function write(tx: Tx, record: FoundRecord, now: number, done: Written): Promise<Fate> {
  const { artist, event_url: eventUrl } = record;
  let city = await cityOf(tx, record.city, record.country, done.log);
  const elsewhere = await citiesOf(tx, record, city, done.log);
  const artistId = await artistNamed(tx, artist, done);
  const said = saidBy({ ...record, performers: withFirst(artist, record.performers) }, (why) => done.warnings.push(`Ignored the last day of ${artist} at ${eventUrl}: ${why}`));
  let found: Found = { artist, ...await eveningOf(tx, said, city) };

  const theirs = await tx.concertSource.findMany({ where: { sourceId: { startsWith: `${FOUND}${artistId}:` } }, orderBy: { sourceId: 'asc' }, include: { concert: WITH_SOURCES } });
  const row = await rowOf(tx, found, theirs, elsewhere);
  const sourceId = done.source = row?.sourceId ?? freeId(artistId, concertDayKey(said.dateStart), theirs);
  if (row && row.lastSeenAt >= now) { // tried again, or the same evening twice in one answer
    done.log.push(`${sourceId} was seen after this record was found; keeping the newer data`);
    return { fate: 'again', concertId: row.concertId, sourceId, changed: [] };
  }
  if (row && row.wrongAt !== null) {
    done.log.push(`${sourceId} is wrong, an admin has said (lib/concertSearch/judge.ts)`);
    return { fate: 'again', concertId: row.concertId, sourceId, changed: [] };
  }
  if (!row) done.brought!.newSourceOf = artistId;

  const before = row && without(readSaid(row.said)!, record.dropped ?? {});
  const known = before && await foundBy(tx, row);
  let spelled: Pick<StoredSaid, 'city' | 'country' | 'city_on_pages'> = { city: record.city, country: record.country };
  if (known && known.cityId !== found.cityId && isNear(known, found) && fold(said.venue ?? '') === fold(before.venue ?? '')) {
    // Donington Park is in Castle Donington for one answer and in Derby for the next: the festival hasn't moved
    spelled = { city: before.city, country: before.country, city_on_pages: record.city };
    city = await cityOf(tx, before.city, before.country, done.log);
    found = { artist, ...await eveningOf(tx, said, city) };
  }
  const all = before ? keepOf(before, said, await leftTown(tx, before, spelled, city)) : said;
  const source = { sourceId, eventUrl, said: storeSaid(all, spelled), pages: JSON.stringify([...new Set([eventUrl, ...record.pages ?? []])]), lastSeenAt: now };

  const place = await concertOf(tx, found, artistId, row, elsewhere);
  let concertId: number;
  if (place === 'new') {
    concertId = await newConcert(tx, source, city, done);
  } else {
    concertId = place;
    if (place !== row?.concertId) done.log.push(`${sourceId} (${artist}) is concert ${place}${row ? `, no longer ${row.concertId}` : ''}`);
    // On another concert it speaks for no other answer there; where it is the only one, retell() marks it
    const data = { ...source, concertId: place, goneAt: null, missedAt: null, ...(place !== row?.concertId && { leads: false }) };
    await tx.concertSource.upsert({ where: { sourceId }, create: { ...data, firstSeenAt: now }, update: data });
    await retell(tx, place, done);
  }
  if (row && place !== row.concertId) await retell(tx, row.concertId, done); // without this one
  return { fate: place === 'new' ? 'new' : row ? 'again' : 'joined', concertId, sourceId, changed: done.changes.get(concertId) ?? [] };
}

/** What the row has said so far, with what is said now. */
function keepOf(before: StoredSaid, said: Said, moved: boolean): Said {
  const known = saidBy(before);
  const [artist, ...others] = JSON.parse(said.performers) as string[];
  const all = { ...keepKnown(known, said, moved), performers: storedJson(withFirst(artist, [...others, ...before.performers])) };
  const [end, knownEnd] = [said, known].map((s) => s.dateEnd ?? s.dateStart);
  // The band's own day at a festival: that it lasts longer was known before
  return known.dateStart <= said.dateStart && end <= knownEnd ? { ...all, dateStart: known.dateStart, dateEnd: known.dateEnd } : all;
}

/** The artist, and who else plays, each once. */
function withFirst(artist: string, others: string[]): string[] {
  const names = [artist];
  for (const name of others) if (!names.some((n) => fold(n) === fold(name))) names.push(name);
  return names;
}

/** Where else the answer has the artist on these days (CityNormalized). */
async function citiesOf(tx: Tx, { also = [] }: FoundRecord, here: CityMapping, log: string[]): Promise<number[]> {
  const ids: number[] = [];
  for (const { city, country } of also) {
    try {
      if (city.trim()) ids.push((await cityOf(tx, city, country, log)).cityNormalizedId);
    } catch (e) {
      if (!(e instanceof UnknownCountryError)) throw e; // the other record says so itself
    }
  }
  return ids.filter((id) => id !== here.cityNormalizedId);
}

function freeId(artistId: number, day: string, rows: Row[]): string {
  for (let nth = 1; ; nth++) if (!rows.some((r) => r.sourceId === foundId(artistId, day, nth))) return foundId(artistId, day, nth);
}

/**
 * The concert it belongs to, or that it is a new one.
 *
 * The stored shows are taken as they are without this row, or what it has said there itself would keep it there. Where
 * nothing is found it stays. It stays, too, on a concert that nobody else names now: when that one and the one it was
 * found to be are the same show, lib/duplicates.ts merges them, with everybody's marks.
 */
async function concertOf(tx: Tx, found: Found, artistId: number, row: Row | null, elsewhere: number[]): Promise<number | 'new'> {
  const shows = (await showsBetween(tx, found.countryId, found)).filter((s) => s.id !== row?.concertId);
  const own = row && await showWithout(tx, row);
  if (own) shows.push(own);
  const place = placeOf(found, artistId, shows.filter((s) => !elsewhere.includes(s.cityId)));
  if (!row) return place ?? 'new';
  if (own && elsewhere.includes(own.cityId)) return place ?? 'new';
  const shared = row.concert.sources.some((s) => s.sourceId !== row.sourceId && s.goneAt === null);
  return (shared && place) || row.concertId;
}

/** Its concert as the other sources tell it. Null: there is no other. */
async function showWithout(tx: Tx, { sourceId, concert }: Row): Promise<Shown | null> {
  const others = concert.sources.filter((s) => s.sourceId !== sourceId);
  const by = await toldBy(tx, concert, (s) => others.includes(s));
  return by && await shownAs(tx, concert.id, by.told, by.city, others);
}
