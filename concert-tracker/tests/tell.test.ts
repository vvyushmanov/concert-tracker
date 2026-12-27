/**
 * What a concert shows out of what its sources say (lib/tell.ts, #345). That it is the same as before for a
 * concert that has listings only: ingest-page.test.ts compares them after everything the writer stores.
 *   npx tsx tests/tell.test.ts
 */
import { saidBy, type StoredSaid } from '@/lib/ingest/said';
import { tell, type Source, type Told } from '@/lib/tell';

let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, msg: string) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? passed++ : failed++;
  console.log(ok ? `  ✅ ${msg}` : `  ❌ ${msg}\n     got  ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`);
};

const PARIS = { id: 10, countryId: 1, cityNormalizedId: 1 };
const SUBURB = { id: 11, countryId: 1, cityNormalizedId: 1 };
const LYON = { id: 20, countryId: 1, cityNormalizedId: 2 };
const nothing: StoredSaid = {
  event_name: null, date_start: '2027-05-20', date_end: null, venue: null, city: '', country: '', postal_code: null, performers: ['Head'],
  image_url: null, organizer: null, organizer_url: null, ticket_links: null,
};
const source = (sourceId: string, eventUrl: string, says: Partial<StoredSaid>, over: Partial<Source> = {}): Source =>
  ({ sourceId, eventUrl, leads: true, goneAt: null, city: PARIS, said: saidBy({ ...nothing, ...says }), ...over });

const FEST = {
  event_name: 'Night of Metal', venue: 'Olympia', postal_code: '75009', performers: ['Head', 'Support'], image_url: 'https://en.concerts-metal.com/a.jpg',
  organizer: 'Promoter', organizer_url: 'https://promoter.example/', ticket_links: [{ vendor: 'Shop', url: 'lkt_1.html', price: '45 EUR' }],
};
const listing = (says: Partial<StoredSaid> = {}, over: Partial<Source> = {}, number = 1) =>
  source(`cm:${number}`, `https://en.concerts-metal.com/concert_-_x-${number}.html`, { ...FEST, ...says }, over);
const page = (says: Partial<StoredSaid> = {}, over: Partial<Source> = {}, artist = 7) =>
  source(`web:${artist}:1810771200`, `https://band.example/tour`, { venue: "L'Olympia", performers: ['Head'], ticket_links: [{ url: '/tickets/1' }], ...says }, over);

/** The same whatever the order in which the sources are read. */
function told(sources: Source[], order?: string[]): Told {
  const { told: first } = tell(sources, order)!;
  eq(tell([...sources].reverse(), order)!.told, first, '  (in the other order, too)');
  return first;
}
const links = (t: Told) => (JSON.parse(t.ticketLinks) as { url: string }[]).map((l) => l.url);
const bill = (t: Told) => JSON.parse(t.performers) as string[];
const DAY = Date.UTC(2027, 4, 20) / 1000;
const SHOP = 'https://en.concerts-metal.com/lkt_1.html';
const WEB_FIRST = ['web', 'cm'];

console.log('\n== one source ==');
eq(tell([]), null, 'none: nothing to tell');
let t = told([listing()]);
eq([t.eventName, t.venue, t.cityMappingId, t.postalCode, bill(t), t.imageUrl, t.organizer, t.organizerUrl, t.eventUrl, t.dateEnd === t.dateStart],
  ['Night of Metal', 'Olympia', 10, '75009', ['Head', 'Support'], FEST.image_url, 'Promoter', 'https://promoter.example/', 'https://en.concerts-metal.com/concert_-_x-1.html', true], 'a listing: as it says');
eq(JSON.parse(t.ticketLinks), [{ url: SHOP, vendor: 'Shop', price: '45 EUR' }], 'its links are whole addresses');
t = told([page()]);
eq([t.eventName, t.venue, t.imageUrl, links(t)], ['Head', "L'Olympia", null, ['https://band.example/tickets/1']], "a page: the artist's name where it names no event");
eq(told([listing({ venue: 'TBA' })]).venue, 'TBA', 'an unknown venue is shown as the source says it');

console.log('\n== the crawl leads, a page fills its gaps ==');
t = told([listing(), page({ performers: ['Head', 'Guest'], event_name: 'Tour 2027' })]);
eq([t.eventName, t.venue, t.eventUrl], ['Night of Metal', 'Olympia', 'https://en.concerts-metal.com/concert_-_x-1.html'], 'what it says itself stays');
eq([bill(t), links(t)], [['Head', 'Support', 'Guest'], [SHOP, 'https://band.example/tickets/1']], 'who else plays and who else sells is added');
eq(bill(told([listing(), page({ performers: ['HEAD', 'Süpport'] })])), ['Head', 'Support'], 'nobody twice, however they are spelled');
const same = { ticket_links: [{ url: SHOP }] };
eq(links(told([listing(), page(same)])), [SHOP], 'nor an address');
for (const venue of [null, 'TBA', 'To be announced']) {
  const { told: now, filled } = tell([listing({ venue, postal_code: null }), page()])!;
  eq([now.venue, now.postalCode, filled], ["L'Olympia", null, { venue: 'web:7:1810771200' }], `a venue that is ${JSON.stringify(venue)} comes from the page, and it is known from whom`);
}
eq(told([listing({ venue: 'TBA' }), page({}, { city: SUBURB })]).venue, "L'Olympia", 'also from one that names a suburb');
t = told([listing({ venue: 'TBA', ticket_links: [] }), page({}, { city: LYON })]);
eq([t.venue, t.cityMappingId, links(t)], ['TBA', 10, ['https://band.example/tickets/1']], 'no hall of another city; "no offers" is an answer for the listing only');
eq(told([listing({ venue: 'TBA' }), page({ venue: null })]).venue, 'TBA', 'the page no longer names one: it is open again');
t = told([listing({ venue: 'TBA', ticket_links: null }), page({ date_start: '2027-05-21', performers: ['Head', 'Guest'] })]);
eq([t.venue, bill(t), links(t)], ['TBA', ['Head', 'Support'], []], 'a page that says another day fills nothing');
t = told([listing({ date_end: '2027-05-22', venue: null }), page({ date_start: '2027-05-21', venue: 'Main stage' })]);
eq([t.dateStart < t.dateEnd, t.venue], [true, 'Main stage'], 'but one day of a festival is a part of it');

eq(bill(told([listing({ performers: ['Head', 'Stab', 'Stab'] }), page({ performers: ['stab', 'Guest'] })])), ['Head', 'Stab', 'Stab', 'Guest'], 'a listing may name two bands that are called the same');

console.log('\n== a page leads, the crawl fills its gaps ==');
t = told([listing(), page()], WEB_FIRST);
eq([t.eventName, t.venue, t.eventUrl, t.imageUrl, t.organizer, bill(t), links(t)],
  ['Night of Metal', "L'Olympia", 'https://band.example/tour', FEST.image_url, 'Promoter', ['Head', 'Support'], ['https://band.example/tickets/1', SHOP]],
  'its hall and address, and the name, poster, bill and tickets of the listing');
eq(t.postalCode, null, 'but not the postal code of a hall that is called something else');
eq(told([listing(), page({ venue: 'OLYMPIA' })], WEB_FIRST).postalCode, '75009', 'of the same hall it is');
eq(told([listing(), page({ venue: null })], WEB_FIRST).postalCode, '75009', 'and with the hall that it fills in');
t = told([listing({ performers: ['Fest head', 'Head'] }), page()], WEB_FIRST);
eq([bill(t), t.organizer], [['Fest head', 'Head'], 'Promoter'], 'a page names one artist: who is the headliner, and who organizes it, the listing says');
const two = told([page({ performers: ['Head'] }), page({ performers: ['Other'], ticket_links: [] }, { leads: false }, 8)]);
eq([bill(two), links(two)], [['Head', 'Other'], ['https://band.example/tickets/1']], 'two artists of one evening, found one by one');

console.log('\n== several listings ==');
const old = listing({ venue: 'Old hall', performers: ['Head', 'Somebody'], ticket_links: [{ url: 'lkt_9.html' }] }, { leads: false }, 9);
t = told([old, listing({ image_url: null, venue: null })]);
eq([t.venue, bill(t), links(t)], ['Old hall', ['Head', 'Support'], [SHOP]], 'the marked one speaks; the other fills only what it leaves out');
eq(told([old, listing({ venue: 'TBA' })]).venue, 'TBA', '"TBA" is not left out: the site knows its other listing');
eq(told([old, listing({ venue: 'TBA' }), page()]).venue, "L'Olympia", 'a page may still know better');
eq(told([listing({ performers: ['Head'], organizer: null, organizer_url: null }), listing({ performers: ['Fest head', 'Head'] }, { leads: false }, 9)]).organizer, null,
  "a festival's organizer isn't that of a band's own evening");
eq([links(told([old, listing({ ticket_links: null })])), links(told([old, listing({ ticket_links: [] })]))], [['https://en.concerts-metal.com/lkt_9.html'], []], 'nothing about tickets, and no tickets');

console.log('\n== gone ==');
const gone = { goneAt: 5 };
t = told([listing({}, gone), page()]);
eq([t.eventUrl, t.venue, bill(t), t.imageUrl, links(t)], ['https://band.example/tour', "L'Olympia", ['Head', 'Support'], FEST.image_url, ['https://band.example/tickets/1']],
  'the listing: the page leads, who plays stays, and nothing is sold there any more');
eq(told([listing({}, gone), { ...old, goneAt: null }, page()]).eventUrl, 'https://en.concerts-metal.com/concert_-_x-1.html', 'not while another listing of it is up');
t = told([listing({ venue: 'TBA' }), page({ performers: ['Head', 'Guest'] }, gone)]);
eq([t.venue, bill(t), links(t)], ['TBA', ['Head', 'Support'], [SHOP]], 'the page: what it added goes with it');
t = told([listing({}, gone), page({ performers: ['Head', 'Guest'] }, gone)]);
eq([t.eventUrl, bill(t), links(t)], ['https://en.concerts-metal.com/concert_-_x-1.html', ['Head', 'Support', 'Guest'], [SHOP, 'https://band.example/tickets/1']], 'both: it stays as it was');

const later = { goneAt: 10 };
t = told([listing({}, gone), page({ date_start: '2027-05-21' }, later)]);
eq([t.eventUrl, t.dateStart], ['https://band.example/tour', DAY + 86_400], 'the listing first, then the page that has led since: what the listing said does not come back');
t = told([listing({}, later), page({ performers: ['Head', 'Guest'] }, gone)]);
eq([bill(t), links(t)], [['Head', 'Support'], [SHOP]], 'the page first, then the listing: nor does what the page had added');
t = told([listing({}, gone), page({ performers: ['Support'], organizer: null, organizer_url: null })]);
eq([bill(t), t.organizer], [['Head', 'Support'], 'Promoter'], "a support's page leads: the headliner stays the headliner, and the organizer theirs");
t = told([listing({}, gone), page({ performers: ['Support', 'Guest'], organizer: null, organizer_url: null })]);
eq([bill(t), t.organizer], [['Head', 'Support', 'Guest'], 'Promoter'], 'also when the page names one more');
eq(links(told([listing({}, gone), { ...old, goneAt: null }])), ['https://en.concerts-metal.com/lkt_9.html'], 'tickets come from the listing that is up, not from the marked one that is gone');

console.log('\n== the last day ==');
const fest = { date_end: '2027-05-22' };
t = told([listing(fest, gone), page({ date_end: null })]);
eq(t.dateEnd, DAY + 2 * 86_400, 'a page without one leads: the festival stays as long as it is');
eq(told([listing(fest), page({ date_start: '2027-05-22', date_end: null })], WEB_FIRST).dateEnd, DAY + 2 * 86_400, 'not that of a source that begins on another day');
eq(bill(told([listing(fest, gone), page({ date_end: null }), page({ date_start: '2027-05-22', performers: ['Closer'] }, { leads: false }, 8)])),
  ['Head', 'Support', 'Closer'], 'who plays on the last day is on the bill');
const put = { date_start: '2027-05-25' };
const both = [page(), page(put, { leads: false, sourceId: 'web:7:2' })];
t = told([listing(put, gone), ...both]);
eq([t.dateStart, t.dateEnd], [DAY + 5 * 86_400, DAY + 5 * 86_400], 'put off, and then the listing goes: the answer of before is no first day of a festival');
t = told([listing({ date_end: '2027-05-25' }, gone), ...both]);
eq([t.dateStart, t.dateEnd], [DAY, DAY + 5 * 86_400], 'the first and the last day of one, as the listing had it');

eq(told([page({ venue: 'TBA' }), page({ venue: 'Olympia', performers: ['Other'] }, { leads: false }, 8)]).venue, 'Olympia', '"TBA" of one page says nothing about another');

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
