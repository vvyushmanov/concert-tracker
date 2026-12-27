/**
 * Nothing of a user's is forgotten in their backup (#326): a new table that belongs to a user, a new column
 * of one that is in the file, or a new setting fails here until somebody has decided about it.
 *
 *   npx tsx tests/backup-complete.test.ts
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { Prisma } from '@prisma/client';
import { NOT_EXPORTED } from '@/lib/backup/export';
import { NOT_IN_IT, SETTINGS } from '@/lib/backup/settings';

let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed++;
  (ok ? console.log : console.error)(`  ${ok ? '✅' : '❌'} ${msg}${ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`);
}

/**
 * The tables that are in the file, by their columns: `kept` goes into it (lib/backup/export.ts) and out of it
 * (import.ts), `not` is the server's own or counted anew. A new column: into the file, or say here why not.
 */
const IN_THE_FILE: Record<string, { kept: string; not?: string }> = {
  UserSetting: { kept: 'key value updatedAt', not: 'id valueType createdAt' },
  UserActiveCountry: { kept: 'countryId', not: 'id createdAt updatedAt' }, // since when only says what is news
  UserConcert: { kept: 'concertId status notes isPrivate createdAt updatedAt', not: 'id' },
  UserArtist: { kept: 'artistId playcount playcount12month playcountAt favorite viaSpotify updatedAt', not: 'id createdAt extraPlays extraPlays12 recent' }, // lib/spotify/count.ts counts them
  UnfollowedPlays: { kept: 'artistId playcount playcount12month playcountAt' },
  ArtistHint: { kept: 'artistId dismissed', not: 'createdAt' },
  // A deleted one isn't in it. What is news for a trip begins anew with the import, and so do the prices of its flights.
  // A file shows no trip to friends (`shown`), and who joined whose (`groupId`) is an id of the server
  Trip: { kept: 'name notes dayOut dayBack createdAt updatedAt remindVisa remindGone remindNear remindPrice tickets stays', not: 'id version deletedAt newSince fareKey fareNextAt paidNextAt shown groupId' },
  TripConcert: { kept: 'concertId must', not: 'tripId knownDay knownCityId' },
  TripTold: { kept: 'what day', not: 'tripId at' }, // but for the new concerts they were told about: they are old elsewhere
  TurnedDownWeek: { kept: 'dayBack concertIds', not: 'id createdAt' },
  SpotifyPlay: { kept: 'playedAt trackId artistName artistId source' },
  SpotifyFileRange: { kept: 'fromAt toAt' },
  // Of everybody: what it takes to store a concert elsewhere
  Concert: { kept: 'eventName eventUrl dateStart dateEnd venue cityMappingId countryId postalCode performers imageUrl organizer organizerUrl ticketLinks delistedAt', not: 'id createdAt updatedAt' },
  ConcertSource: { kept: 'eventUrl said firstSeenAt lastSeenAt goneAt pages', not: 'sourceId concertId leads listedAt lookedAt missedAt wrongAt' }, // when it was seen last is in the file, whoever saw it; the number is in the address, and the one with the concert's address leads; what an admin has called wrong is that server's
};

const { models } = Prisma.dmmf.datamodel;
const theirs = (type: string) => type === 'User' || (type in IN_THE_FILE && !type.startsWith('Concert'));
const ofUsers = models.filter((m) => m.name !== 'User' && m.fields.some((f) => f.name === 'userId' || (f.kind === 'object' && f.relationFromFields?.length && theirs(f.type)))).map((m) => m.name);

console.log('Tables of a user:');
eq(ofUsers.length > 15, true, 'are found in the schema');
eq(ofUsers.filter((name) => !(name in IN_THE_FILE) && !(name in NOT_EXPORTED)), [], 'each is in the backup, or on the list of those that are not (NOT_EXPORTED in lib/backup/export.ts)');
eq(Object.keys(IN_THE_FILE).filter((name) => name in NOT_EXPORTED), [], 'none is both');
eq([...Object.keys(IN_THE_FILE), ...Object.keys(NOT_EXPORTED)].filter((name) => !models.some((m) => m.name === name)), [], 'and none is named that is gone');

console.log('Their columns:');
for (const [name, { kept, not = '' }] of Object.entries(IN_THE_FILE)) {
  const columns = models.find((m) => m.name === name)!.fields.filter((f) => f.kind !== 'object' && f.name !== 'userId').map((f) => f.name);
  eq(columns.sort(), [...kept.split(' '), ...not.split(' ').filter(Boolean)].sort(), name);
}

console.log('Settings of a user:');
const root = join(__dirname, '..');
const files = ['lib', 'app'].flatMap((dir) => readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f)).map((f) => join(dir, f)));
const used = new Set<string>();
for (const file of files.filter((f) => !f.startsWith(join('lib', 'backup')))) {
  const code = readFileSync(join(root, file), 'utf8');
  if (!/\buserSetting\b/.test(code)) continue;
  for (const [, key] of code.matchAll(/(?:\bkey: |\bKEY = |_KEY = )'([A-Z][A-Z_]+)'/g)) if (key !== 'USER_MANAGEMENT') used.add(key); // that one is only in the audit log
}
eq(used.size >= 8, true, 'are found in the code');
eq([...used].filter((key) => !(key in SETTINGS) && !(key in NOT_IN_IT)), [], 'each is in SETTINGS or in NOT_IN_IT of lib/backup/settings.ts');
const example = JSON.parse(readFileSync(join(__dirname, 'backup-v2.json'), 'utf8')).settings as Record<string, { value: unknown }>;
eq(Object.entries(example).filter(([key, { value }]) => JSON.stringify(SETTINGS[key]?.read(SETTINGS[key].store(value) ?? '')) !== JSON.stringify(value)).map(([key]) => key), [], 'those of the example (backup-v2.json) are taken as they are');

console.log(failed ? `\n${failed} failed` : '\nAll passed');
process.exit(failed ? 1 : 0);
