/**
 * Reading Spotify's file "Extended streaming history" (#180): what counts as a play, what time the
 * file covers, and the parts it is sent in.
 *   npx tsx tests/spotify-history-file.test.ts
 */
import { strToU8, zipSync } from 'fflate';
import { NotAHistory, parts, readHistory, type GivenFile, type Part } from '@/lib/spotify/historyFile';

let passed = 0;
let failed = 0;
function eq<T>(actual: T, expected: T, msg: string) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const T = Math.floor(Date.parse('2020-01-01T00:00:00Z') / 1000);
const ID = '4uLU6hMCjMI75M1A2tKUQC';
/** An entry as Spotify writes it, `minute` minutes into 2020. */
const entry = (minute: number, artist: string | null, more: object = {}) => ({
  ts: new Date((T + minute * 60) * 1000).toISOString().replace('.000Z', 'Z'), platform: 'ios', ms_played: 200_000, conn_country: 'GE', ip_addr: '192.0.2.7',
  master_metadata_track_name: artist && 'A song', master_metadata_album_artist_name: artist, master_metadata_album_album_name: artist && 'An album',
  spotify_track_uri: artist && `spotify:track:${ID}`, episode_name: null, episode_show_name: null, spotify_episode_uri: null, reason_start: 'trackdone', shuffle: false, skipped: false, incognito_mode: false, ...more,
});
const json = (name: string, entries: unknown): GivenFile => ({ name, bytes: strToU8(JSON.stringify(entries)) });
const zip = (files: Record<string, unknown>): GivenFile => ({
  name: 'my_spotify_data.zip', bytes: zipSync(Object.fromEntries(Object.entries(files).map(([name, entries]) => [name, typeof entries === 'string' ? strToU8(entries) : strToU8(JSON.stringify(entries))]))),
});
const DIR = 'Spotify Extended Streaming History/';
const at = (minute: number) => T + minute * 60;
const refused = async (...files: GivenFile[]) => readHistory(files).then(() => 'read', (e) => (e instanceof NotAHistory ? e.message : `!! ${e}`));

async function main() {
  console.log('\nwhat counts');
  const history = await readHistory([zip({
    [`${DIR}Streaming_History_Audio_2020_1.json`]: [entry(60, 'Beta'), entry(50, 'Alpha')],
    [`${DIR}Streaming_History_Audio_2020_0.json`]: [
      entry(0, 'Alpha'), entry(10, 'Alpha', { ms_played: 29_999 }), entry(11, 'Alpha', { ms_played: 30_000 }), entry(20, null, { episode_name: 'A talk', spotify_episode_uri: 'spotify:episode:x' }),
      entry(30, ' Gamma ', { spotify_track_uri: 'spotify:local:x' }), entry(31, 'x'.repeat(300)), { ts: 'nonsense', ms_played: 1 }, null,
    ],
    [`${DIR}Streaming_History_Video_2020.json`]: [entry(40, 'Clip'), entry(100, 'Later clip')],
    [`${DIR}ReadMeFirst_ExtendedStreamingHistory.pdf`]: 'pdf',
    [`${DIR}Other.json`]: { not: 'a list' },
    [`__MACOSX/${DIR}._Streaming_History_Audio_2020_0.json`]: 'x',
  })]);
  eq(history.plays.map(([t, artist, track]) => [(t - T) / 60, artist.slice(0, 10), track]), [
    [0, 'Alpha', ID], [11, 'Alpha', ID], [30, 'Gamma', 'local'], [31, 'xxxxxxxxxx', ID], [40, 'Clip', ID], [50, 'Alpha', ID], [60, 'Beta', ID],
  ], '30 seconds of a song or a clip, in order of time');
  eq([history.short, history.other, history.plays[3][1].length], [1, 1, 255], 'a short one and a podcast are counted as left out');
  eq(history.ranges, [{ from: at(0), to: at(60) }], 'a zip covers everything from its first song to its last; clips say nothing about the time');
  eq(JSON.stringify(history).includes('192.0.2.7'), false, 'no address in it');

  console.log('\nfiles chosen one by one');
  const loose = await readHistory([json('b.json', [entry(100, 'Beta'), entry(120, 'Beta')]), json('a.json', [entry(0, 'Alpha'), entry(10, 'Alpha')]), json('c.json', [entry(110, 'Beta'), entry(130, 'Beta')])]);
  eq(loose.ranges, [{ from: at(0), to: at(10) }, { from: at(100), to: at(130) }], 'may have others missing between them');

  console.log('\nwhat is not a history');
  const ask = 'Ask Spotify for "Extended streaming history" and choose the zip it sends you.';
  eq(await refused(json('StreamingHistory_music_0.json', [{ endTime: '2020-01-01 00:00', artistName: 'Alpha', trackName: 'x', msPlayed: 60000 }])), `That is the short history from "Account data": one year, without the tracks. ${ask}`, 'the ordinary data file');
  eq(await refused(json('x.json', [{ a: 1 }])), `There is no streaming history in it. ${ask}`, 'other JSON');
  eq(await refused(json('Streaming_History_Video_2020.json', [entry(1, 'Clip')])), 'Only videos are in it. The songs are in the files named "Streaming_History_Audio", or choose the whole zip.', 'the videos alone, which say nothing about the time');
  eq(await refused({ name: 'x.pdf', bytes: strToU8('%PDF') }), `x.pdf is neither a zip nor JSON. ${ask}`, 'another file');
  eq(await refused({ name: 'x.zip', bytes: strToU8('PK\x03\x04 cut') }), 'x.zip is damaged. Download it again.', 'half a zip');
  eq(await refused(zip({ 'a.json': [entry(1, 'Alpha')], 'b.json': '[{"ts"' })), "b.json in the zip can't be read. Download it again.", 'a damaged file in the zip');

  console.log('\nthe parts');
  const cut = (minutes: number[], ranges: [number, number][], size: number) =>
    parts({ plays: minutes.map((m, i) => [at(m), `A${i % 2}`, ID]), ranges: ranges.map(([from, to]) => ({ from: at(from), to: at(to) })) }, size);
  const shape = (all: Part[]) => all.map((p) => [(p.from - T) / 60, (p.to - T) / 60, p.plays.length]);
  eq(shape(cut([0, 1, 2, 3, 4], [[0, 9]], 2)), [[0, 1, 2], [1, 3, 2], [3, 9, 1]], 'touch each other, and end where the file does');
  eq(shape(cut([0, 1, 1, 1, 2], [[0, 2]], 2)), [[0, 1, 4], [1, 2, 1]], 'plays of one second stay together');
  eq(shape(cut([0, 5, 20], [[0, 10], [15, 20]], 9)), [[0, 10, 2], [15, 20, 1]], 'what is missing between two files stays missing');
  eq(shape(cut([20], [[0, 10], [15, 20]], 9)), [[0, 10, 0], [15, 20, 1]], 'a time in which nothing was played is covered too');
  eq(cut([0, 1, 2], [[0, 2]], 9)[0].artists, ['A0', 'A1'], 'each name once');
  eq(cut([0, 1, 2], [[0, 2]], 9)[0].plays.map((p) => p[1]), [0, 1, 0], 'and its number with the play');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main();
