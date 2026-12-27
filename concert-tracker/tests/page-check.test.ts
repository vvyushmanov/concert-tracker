/**
 * Is a concert on a page (lib/pageCheck)? The pages are built as real ones are (a band's tour page, news, shops,
 * venues, festivals), shortened, and with bands that don't exist. No database, no network.
 *
 *   npx tsx tests/page-check.test.ts
 */
import { check, otherDays, type Claim } from '@/lib/pageCheck/check';
import type { Opened } from '@/lib/pageCheck/openPage';
import { readPage } from '@/lib/pageCheck/page';
import { reader, verify } from '@/lib/pageCheck/verify';

let passed = 0;
let bad = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  g === w ? passed++ : bad++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${g}\n       want ${w}`);
};

const ON = '2026-12-20'; // the day all pages are read on
const page = (title: string, body: string, head = '') => `<!DOCTYPE html><html><head><title>${title}</title>${head}</head><body>${body}</body></html>`;
const SITE = 'https://news.example/iron-vale-announce-tour';
const claim = (day: string, city: string | string[], more: Partial<Claim> = {}): Claim => ({ artist: 'Iron Vale', day, cities: [city].flat(), ...more });
const find = (html: string, c: Claim, url = SITE) => check(c, readPage(html, url, ON));
/** 'yes', or what is missing. */
const is = (html: string, c: Claim, url = SITE) => { const f = find(html, c, url); return f.kind === 'confirmed' ? 'yes' : f.missing; };
const ticket = (html: string, c: Claim, url = SITE) => { const f = find(html, c, url); return f.kind === 'confirmed' ? f.ticketUrl ?? 'none' : f.missing; };
const said = (html: string, c: Claim, url = SITE) => { const f = find(html, c, url); return f.kind === 'confirmed' ? f.said : f.missing; };

console.log('— tour pages —');
const own = page('Iron Vale – Official Website', `<nav><a href="/">Home</a><a href="/tour">Tour</a></nav><h1>Tour 2027</h1>
  <div class="row"><span>12.03.</span><span>Berlin</span><span>Halle am Ufer</span><a href="https://www.eventim.de/event/1">Tickets</a></div>
  <div class="row"><span>13.03.</span><span>Hamburg</span><span>Große Freiheit 36</span><a href="https://www.eventim.de/event/2">Tickets</a></div>
  <div class="row"><span>15.03.</span><span>Köln</span><span>Essigfabrik</span><span>ausverkauft</span></div>`);
const OWN = 'https://www.ironvale.example/tour';
eq([is(own, claim('2027-03-12', 'Berlin'), OWN), is(own, claim('2027-03-13', 'Hamburg'), OWN), is(own, claim('2027-03-15', ['Cologne', 'Köln']), OWN)], ['yes', 'yes', 'yes'], 'the band\'s own: rows that don\'t name it, in German');
eq([is(own, claim('2027-03-13', 'Berlin'), OWN), is(own, claim('2027-03-12', 'Hamburg'), OWN)], ['not beside', 'not beside'], 'a city of the next row');
eq([is(own, claim('2027-03-14', 'Berlin'), OWN), is(own, claim('2027-03-12', 'Leipzig'), OWN)], ['day', 'city'], 'a day and a city that aren\'t there');
eq(is(own, claim('2027-03-12', 'Berlin', { artist: 'Ashen Crown' }), OWN), 'artist', 'another band\'s site');

const sheet = page('Tour | Iron Vale', '<h2>Tour</h2>' + [['MAR', '12', 'FRI', 'Praha, CZ', 'Palác Akropolis'], ['MAR', '14', 'SUN', 'Kraków, PL', 'Kwadrat'], ['MAR', '16', 'TUE', 'Budapest, HU', 'Dürer Kert']]
  .map((row) => `<article>${row.map((cell) => `<div>${cell}</div>`).join('')}</article>`).join(''));
eq([is(sheet, claim('2027-03-12', ['Prague', 'Praha'])), is(sheet, claim('2027-03-14', ['Krakow'])), is(sheet, claim('2027-03-16', 'Budapest'))], ['yes', 'yes', 'yes'], 'calendar sheets: month, day and weekday in boxes of their own');
eq(is(sheet, claim('2027-03-14', 'Budapest')), 'not beside', 'and the box below is another concert');

const news = page('Iron Vale announce European tour with Ashen Crown', `<h1>Iron Vale announce European tour with Ashen Crown</h1><p>The band returns in spring. "We can't wait", says the singer.</p>
  <p>March 2027<br>03/12 – Berlin, DE @ Halle am Ufer<br>03/14 – Paris, FR @ Le Trabendo<br>03/15 – Lyon, FR @ Transbordeur</p>`);
eq([is(news, claim('2027-03-14', 'Paris')), is(news, claim('2027-03-15', 'Lyon')), is(news, claim('2027-03-14', 'Lyon'))], ['yes', 'yes', 'not beside'], 'news: a line for each date, the month first');
eq(is(news, claim('2027-12-03', 'Berlin')), 'day', '03/12 isn\'t 3 December where 03/14 stands beside it');

const album = (sentence: string, open = '<p>', close = '</p>') => page('Iron Vale announce European tour', [sentence, '12.03.2027 Berlin, Halle am Ufer', '13.03.2027 Hamburg, Gruenspan'].map((t) => open + t + close).join(''));
eq(['Iron Vale release their new album on 12 February 2027', 'Iron Vale release their new album on 12 February 2027, their fifth'].flatMap((t) => [is(album(t), claim('2027-03-12', 'Berlin')), is(album(t, '', '<br>'), claim('2027-03-12', 'Berlin'))]), Array(4).fill('yes'), 'a sentence about the band with another day isn\'t a row of the list');

console.log('— languages —');
for (const [what, line, day, cities] of [
  ['French', 'vendredi 12 mars 2027 – Lyon, Transbordeur', '2027-03-12', ['Lyon']],
  ['Spanish', 'Viernes 12 de marzo de 2027 – Madrid, Sala Mon', '2027-03-12', ['Madrid']],
  ['Italian', 'venerdì 12 marzo 2027 – Milano, Alcatraz', '2027-03-12', ['Milan', 'Milano']],
  ['Portuguese', '12 de março de 2027 – Lisboa, LAV', '2027-03-12', ['Lisbon', 'Lisboa']],
  ['Dutch', 'vr 12 maart 2027 – Tilburg, 013', '2027-03-12', ['Tilburg']],
  ['Polish', '12 marca 2027 – Warszawa, Progresja', '2027-03-12', ['Warsaw', 'Warszawa']],
  ['Czech', 'pátek 12. března 2027 – Brno, Sono', '2027-03-12', ['Brno']],
  ['Hungarian', '2027. március 12. – Budapest, Barba Negra', '2027-03-12', ['Budapest']],
  ['Romanian', '12 martie 2027 – București, Quantic', '2027-03-12', ['Bucharest', 'București']],
  ['Turkish', '12 Mart 2027 – İstanbul, IF Performance Hall', '2027-03-12', ['Istanbul', 'İstanbul']],
  ['Bulgarian', '12 март 2027 – София, Joy Station', '2027-03-12', ['Sofia', 'София']],
  ['Serbian', '12. mart 2027 – Beograd, Dom omladine', '2027-03-12', ['Belgrade', 'Beograd']],
  ['Greek', 'Παρασκευή 12 Μαρτίου 2027 – Αθήνα, Fuzz Club', '2027-03-12', ['Athens', 'Αθήνα']],
  ['Swedish', 'fredag 12 mars 2027 – Göteborg, Pustervik', '2027-03-12', ['Gothenburg', 'Göteborg']],
  ['Finnish', 'pe 12.3.2027 – Helsinki, Tavastia', '2027-03-12', ['Helsinki']],
] as [string, string, string, string[]][]) {
  const html = page('Iron Vale', `<p>${line}</p><p>${line.replace(/12/, '19').replace(cities[cities.length - 1], 'Oslo')}</p>`);
  eq([is(html, claim(day, cities)), is(html, claim(day, 'Oslo')), is(html, claim(day.replace('2027', '2026'), cities))], ['yes', 'not beside', 'another year'], what);
}

console.log('— ticket shops —');
const beside = page('Iron Vale Tickets', '<ul><li>12.03.2027 Iron Vale, Berlin</li></ul><h3>Das könnte dir gefallen</h3><ul><li>13.03.2027 Ashen Crown, Hamburg</li><li>14.03.2027 Nordwind, Leipzig</li><li>15.03.2027 Hollow Tide, Bonn</li></ul>');
eq([is(beside, claim('2027-03-12', 'Berlin')), is(beside, claim('2027-03-13', 'Hamburg'))], ['yes', 'artist not beside'], 'the band\'s page in a shop, and what else it sells');
const shop = page('Metal &amp; Rock Tickets', `<h1>Metal &amp; Rock</h1><ul>
  <li><a href="/event/iron-vale-1"><b>Iron Vale</b> <span>Fr. 12.03.2027</span> <span>Berlin, Halle am Ufer</span></a></li>
  <li><a href="/event/ashen-crown-7"><b>Ashen Crown</b> <span>Sa. 13.03.2027</span> <span>Hamburg, Gruenspan</span></a></li>
  <li><a href="/event/iron-vale-2"><b>Iron Vale</b> <span>So. 14.03.2027</span> <span>Leipzig, Täubchenthal</span></a></li></ul>`);
const SHOP = 'https://www.eventim.de/metal';
eq([is(shop, claim('2027-03-12', 'Berlin'), SHOP), is(shop, claim('2027-03-14', 'Leipzig'), SHOP)], ['yes', 'yes'], 'rows of a list');
eq(is(shop, claim('2027-03-13', 'Hamburg'), SHOP), 'artist not beside', 'ANOTHER BAND\'S CONCERT: the band is on the page, the day and the city are in one row');
const machine = (more = '') => `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"MusicEvent","name":"Iron Vale + Ashen Crown","startDate":"2027-03-12T19:30:00+01:00","endDate":"2027-03-13",
  "location":{"@type":"Place","name":"Alcatraz","address":{"@type":"PostalAddress","addressLocality":"Milano","addressCountry":"IT"}},"performer":[{"@type":"MusicGroup","name":"Iron Vale"},{"name":"Ashen Crown"}],
  "offers":{"@type":"Offer","url":"https://www.ticketone.it/event/99"}${more}}]}</script>`;
const italian = page('Biglietti', '<p>Acquista ora</p>', machine());
eq(said(italian, claim('2027-03-12', ['Milan', 'Milano'], { venue: 'Alcatraz', lineup: ['Ashen Crown', 'Nordwind'], lastDay: '2027-03-13' })), { lastDay: true, venue: true, eventName: false, lineup: ['Ashen Crown'] }, 'what a page says for machines');
eq([is(italian, claim('2027-03-13', 'Milano')), is(italian, claim('2027-03-12', 'Roma')), is(italian, claim('2027-03-12', 'Milano', { artist: 'Nordwind' }))], ['day', 'city', 'artist'], 'day, city and band have to be right there, too');
eq(is(page('Biglietti', '', machine(',"eventStatus":"https://schema.org/EventCancelled"')), claim('2027-03-12', 'Milano')), 'cancelled', 'a cancelled one');
eq(is(page('Biglietti', '<ul><li>12.03.2027 Milano, Iron Vale – ANNULLATO</li></ul>', machine()), claim('2027-03-12', 'Milano')), 'cancelled', 'cancelled where one reads it, and the machines haven\'t been told');
eq(is(page('Iron Vale', '<h1>Iron Vale</h1><p>Alcatraz, 20:00</p><ul><li>12.03.2027 Ashen Tide, Milano – ANNULLATO</li><li>14.03.2027 Nordwind, Milano</li></ul>', machine()), claim('2027-03-12', 'Milano')), 'yes', 'another band\'s row is cancelled');
eq(is(page('x', '', machine().replace('"@graph"', '"@graph')), claim('2027-03-12', 'Milano')), 'day', 'what can\'t be read is left out');

const priced = page('Clubs', `<table>${[['12.03.', 'Iron Vale', 'Berlin'], ['13.03.', 'Ashen Crown', 'Hamburg'], ['14.03.', 'Nordwind', 'Bonn']].map((r) => `<tr>${[...r, '25 €'].map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`);
eq([is(priced, claim('2027-03-12', 'Berlin')), is(priced, claim('2027-03-12', 'Hamburg')), is(priced, claim('2027-03-13', 'Hamburg', { artist: 'Ashen Crown' }))], ['yes', 'not beside', 'yes'], 'a price at the end of a row, and the next row begins with its day');
const boxes = (...rows: [string, string][]) => rows.map(([who, what]) => `<li><b>${who}</b><div>${what}</div></li>`).join('');
const wrapped = page('Iron Vale Tickets', `<ul>${boxes(['Iron Vale', '12.03.2027 Berlin'])}</ul><h3>Auch interessant</h3><ul>${boxes(['Ashen Crown', '13.03.2027 Hamburg'], ['Nordwind', '14.03.2027 Bonn, Harmonie'], ['Hollow Tide', '15.03.2027 Leipzig'])}</ul>`);
eq([is(wrapped, claim('2027-03-12', 'Berlin')), is(wrapped, claim('2027-03-13', 'Hamburg')), is(wrapped, claim('2027-03-14', 'Bonn'))], ['yes', 'artist not beside', 'artist not beside'], 'what else a shop sells, with day and city in a box of their own');
const fest = page('Iron Vale – Tour', '<ul><li>12.03.2027 Berlin, Halle am Ufer</li><li>13.03.2027 Hamburg, Gruenspan</li><li>14.03.2027 Leipzig, Iron Vale Fest</li></ul>');
eq([is(fest, claim('2027-03-12', 'Berlin'), OWN), is(fest, claim('2027-03-14', 'Leipzig'), OWN)], ['yes', 'yes'], 'on the band\'s own site one row may name it and the others don\'t');

eq(is(page('Clubs', '<ul><li><b>Iron Vale</b> <span>12.03.2027</span> <span>Berlin</span> <span><span>€</span>27.10</span></li><li><b>Nordwind</b> <span>14.03.2027</span> <span>Bonn</span> <span><span>€</span>19.10</span></li></ul>'), claim('2027-03-12', 'Berlin')), 'yes', 'a price whose sign has an element of its own');

console.log('— venues —');
const venue = page('Iron Vale | 12 marca 2027 | Progresja, Warszawa', '<h1>Iron Vale</h1><p>Support: Ashen Crown</p><p>Bramy: 19:00</p><a href="https://www.eventim.pl/event/5">Kup bilet</a><aside><h3>Inne koncerty</h3><ul><li>Nordwind</li><li>19 marca: Hollow Tide</li></ul></aside>');
eq(is(venue, claim('2027-03-12', ['Warsaw', 'Warszawa'])), 'yes', 'the page of one evening');
eq(said(venue, claim('2027-03-12', 'Warszawa', { venue: 'Progresja', lineup: ['Ashen Crown', 'Nordwind', 'Hollow Tide'] })), { lastDay: false, venue: true, eventName: false, lineup: ['Ashen Crown'] }, 'who else plays, without what else the venue has');
eq(is(venue, claim('2027-03-12', 'Warszawa', { artist: 'Ashen Crown' })), 'yes', 'the support plays there, too');
eq([is(venue, claim('2027-03-12', 'Warszawa', { artist: 'Nordwind' })), is(venue, claim('2027-03-12', 'Warszawa', { artist: 'Hollow Tide' }))], ['artist not beside', 'artist not beside'], 'and who plays another evening doesn\'t');

eq(is(page('Iron Vale | 12 marca 2027 | Progresja, Warszawa', '<h1>Iron Vale</h1><p>Inne koncerty: 19 marca: Hollow Tide, 21 marca: Nordwind</p>'), claim('2027-03-12', 'Warszawa', { artist: 'Hollow Tide' })), 'artist not beside', 'nor who plays on one of several other evenings');
const club = page('Club', '<ul><li>11.03.2027 Coverband Night</li><li>12.03.2027 Iron Vale, Berlin</li><li>13.03.2027 Iron Vale, Berlin, a tribute</li></ul>');
eq([is(club, claim('2027-03-12', 'Berlin')), is(club, claim('2027-03-13', 'Berlin'))], ['yes', 'artist not beside'], 'a cover band the evening before');

console.log('— festivals —');
const festival = page('Nordlicht Open Air 2027 | 4. - 6. Juni 2027 | Nürburg', `<h1>Nordlicht Open Air 2027</h1><p>4. - 6. Juni 2027, Nürburgring, Nürburg</p>
  <ul><li>Iron Vale</li><li>Ashen Crown</li><li>Death Vale</li></ul><p>Drei Tage am See, mit Zeltplatz, Frühstück und kurzen Wegen. Das Gelände öffnet am Donnerstag, die erste Band beginnt am Freitagnachmittag. Wer mit der Bahn kommt, nimmt ab Bahnhof den Bus.</p><p>Der Sänger hat schon mit Musikern von Hollow Tide gespielt.</p>`);
eq(said(festival, claim('2027-06-04', 'Nürburg', { eventName: 'Nordlicht Open Air', lastDay: '2027-06-06', venue: 'Nürburgring' })), { lastDay: true, venue: true, eventName: true, lineup: [] }, 'a lineup below the days, with name, place and last day');
eq(is(festival, claim('2027-06-04', 'Nürburg', { artist: 'Hollow Tide' })), 'artist not beside', 'a band that is only told about isn\'t in the lineup');
eq(is(festival, claim('2027-06-07', 'Nürburg')), 'day', 'the day after');
const byDay = page('Lineup', '<h1>Lineup</h1><section><h2>Fredag 4 juni 2027, Göteborg</h2><p>Iron Vale, Ashen Crown</p></section><section><h2>Lördag 5 juni 2027, Göteborg</h2><p>Nordwind, Hollow Tide</p></section>');
eq([is(byDay, claim('2027-06-04', 'Göteborg')), is(byDay, claim('2027-06-05', 'Göteborg')), is(byDay, claim('2027-06-05', 'Göteborg', { artist: 'Nordwind' }))], ['yes', 'artist not beside', 'yes'], 'a lineup for each day: only the band\'s own');

console.log('— last year\'s date —');
const line = (text: string, title = 'Iron Vale') => page(title, `<ul><li>${text}</li><li>Nordwind</li></ul>`);
eq(is(line('Iron Vale, 12.03.2026, Berlin'), claim('2027-03-12', 'Berlin')), 'another year', 'the year beside it');
eq(is(line('Iron Vale, 12.03., Berlin', 'Iron Vale Tour 2026'), claim('2027-03-12', 'Berlin')), 'another year', 'the year in the title');
eq(is(line('Iron Vale, Thu 12.03., Berlin'), claim('2027-03-12', 'Berlin')), 'another year', 'no year, and a day of the week that 2027 doesn\'t have there');
eq([is(line('Iron Vale, 12.03., Berlin'), claim('2027-03-12', 'Berlin')), is(line('Iron Vale, 12.03., Berlin'), claim('2028-03-12', 'Berlin')), is(line('Iron Vale, 28.12., Berlin'), claim('2027-12-28', 'Berlin'))], ['yes', 'another year', 'another year'], 'no year at all: the next one after the day the page is read');
const years = page('Iron Vale: concerts', '<h2>2026</h2><ul><li>12.03. Berlin</li><li>14.03. Paris</li></ul><h2>2027</h2><ul><li>12.03. Oslo</li><li>14.03. Bergen</li></ul>');
eq([is(years, claim('2027-03-12', 'Oslo')), is(years, claim('2027-03-12', 'Berlin'))], ['yes', 'not beside'], 'years as headings: each list has its own');
eq(is(page('Iron Vale', '<p>12.03. Berlin</p><p>13.03. Paris</p>', '<meta property="article:published_time" content="2025-11-02T10:00:00Z">'), claim('2027-03-12', 'Berlin')), 'another year', 'an old article');

console.log('— other names of the artist —');
const vale = { artist: 'Iron Vale', names: ['Айрон Вейл', 'აირონ ვეილი'] };
eq([is(line('Айрон Вейл, 12.03.2027, Тбилиси', 'Клуб'), claim('2027-03-12', ['Tbilisi', 'Тбилиси'], vale)), is(line('აირონ ვეილი, 12.03.2027, თბილისი', 'კლუბი'), claim('2027-03-12', ['Tbilisi', 'თბილისი'], vale))], ['yes', 'yes'], 'any of them will do');
eq(is(line('Айрон Вейл, 12.03.2027, Тбилиси', 'Клуб'), claim('2027-03-12', ['Tbilisi', 'Тбилиси'])), 'artist', 'one that nobody has named doesn’t');
eq(is(page('Tour', '<ul><li>12.03.2027 Berlin</li><li>13.03.2027 Bonn</li></ul>'), claim('2027-03-12', 'Berlin', { artist: 'Айрон Вейл', names: ['Iron Vale'] }), OWN), 'yes', 'and their own site is the one of any name');
eq(is(line('Айрон Вейлз, 12.03.2027, Berlin', 'Клуб'), claim('2027-03-12', 'Berlin', vale)), 'artist', 'whole words only, in every alphabet');

console.log('— somebody else —');
const other = { artist: 'Vale', longerNames: ['Iron Vale', 'Death Vale'] };
eq(is(shop, claim('2027-03-12', 'Berlin', other), SHOP), 'artist', 'A LONGER NAME: "Iron Vale" isn\'t Vale');
eq(is(own, claim('2027-03-12', 'Berlin', other), OWN), 'artist', 'nor is its site');
eq(is(line('Vale + Iron Vale, 12.03.2027, Berlin'), claim('2027-03-12', 'Berlin', other)), 'yes', 'unless both play');
eq(is(line('Valerie, 12.03.2027, Berlin', 'Clubs'), claim('2027-03-12', 'Berlin', { artist: 'Vale' })), 'artist', 'part of a word');
eq(is(line('Iron Vale Tribute Night, 12.03.2027, Berlin', 'Clubs'), claim('2027-03-12', 'Berlin')), 'artist', 'a tribute');
const namesake = page('Vale (jazz trio), concerts', '<p>Vale, 12.03.2027, Oslo</p><p>Vale, 13.03.2027, Bergen</p>');
eq(is(namesake, claim('2027-03-12', 'Berlin', { artist: 'Vale' })), 'city', 'A NAMESAKE\'S TOUR: it is in other cities');
const report = page('Ashen Crown: tour 2027', '<p>12.03.2027 Ashen Crown, Berlin</p><p>13.03.2027 Ashen Crown, Hamburg</p><p>The guitarist once played with Iron Vale.</p>');
eq(is(report, claim('2027-03-12', 'Berlin')), 'artist not beside', 'a band that an article only mentions');

console.log('— cancelled and moved —');
eq(is(line('Iron Vale, 12.03.2027, Berlin – ABGESAGT'), claim('2027-03-12', 'Berlin')), 'cancelled', 'cancelled, in its row');
eq(is(line('Iron Vale, Berlin, 12.03.2027 verschoben auf 14.10.2027'), claim('2027-03-12', 'Berlin')), 'cancelled', 'moved to another day');
eq(is(line('Iron Vale, 12.03.2027, Berlin – POSTPONED'), claim('2027-03-12', 'Berlin')), 'cancelled', 'moved, nobody knows to when');
eq(is(line('Iron Vale, 12.03.2027, Berlin (verschoben vom Herbst)'), claim('2027-03-12', 'Berlin')), 'yes', 'moved to this day');
eq(is(line('Iron Vale, 12.03.2027, Berlin, verlegt ins Astra'), claim('2027-03-12', 'Berlin')), 'yes', 'moved to another hall');
const evening = (more: string) => page('Iron Vale – Berlin, 12.03.2027', `<h1>Iron Vale</h1><p>12.03.2027, Berlin</p>${more}`);
eq(['<p>Tickets are refunded only if the event is cancelled.</p>', '<a href="/iptal">İptal ve iade</a>', '<p>Bei Absage oder wenn das Konzert abgesagt wird, gibt es das Geld zurück.</p>'].map((t) => is(evening(t), claim('2027-03-12', 'Berlin'))), ['yes', 'yes', 'yes'], 'what the terms say about cancelled ones');
eq(is(line('Iron Vale, 12.03.2027, Berlin, bei Nordwind im Astra: ABGESAGT'), claim('2027-03-12', 'Berlin')), 'cancelled', '"bei" alone is no condition');
eq([is(evening('<p>Das Konzert ist abgesagt.</p>'), claim('2027-03-12', 'Berlin')), is(page('ABGESAGT: Iron Vale – Berlin, 12.03.2027', '<p>12.03.2027, Berlin</p>'), claim('2027-03-12', 'Berlin'))], ['cancelled', 'cancelled'], 'and one that is');
eq(['Si comunica che il concerto del 12.03.2027 a Berlin è stato annullato', '12.03.2027 Berlin – CANCELLED, ticket holders should contact their point of sale', 'Het concert op 12 maart 2027 in Berlin is uitgesteld'].map((t) => is(line(`Iron Vale: ${t}`), claim('2027-03-12', 'Berlin'))), Array(3).fill('cancelled'), 'words that look like a condition, or like a new day, and aren\'t');
eq(['Tickets cannot be cancelled or refunded.', 'If the event is postponed or cancelled, tickets stay valid.', 'Se il concerto viene annullato, il biglietto è rimborsato.', 'Si le concert est annulé, les billets sont remboursés.'].map((t) => is(evening(`<p>${t}</p>`), claim('2027-03-12', 'Berlin'))), Array(4).fill('yes'), 'more of the terms');
eq(['Orders may be cancelled if the ticket limit is exceeded.', 'Das Konzert kann abgesagt werden, wenn zu wenige kommen.', 'Si votre concert est annulé, vous serez remboursé.', 'Si su evento es cancelado, le devolvemos el dinero.', 'Remboursé si annulé.'].map((t) => is(evening(`<p>${t}</p>`), claim('2027-03-12', 'Berlin'))), Array(5).fill('yes'), 'and more: the condition behind the word, and other words for it');
eq(['POSTPONED, new date: 12.03.2027', 'verschoben, neuer Termin: Fr., 12.03.2027', 'verlegt auf Freitag, den 12.03.2027', 'postponed to a new date: 12.03.2027'].map((t) => is(line(`Iron Vale, Berlin – ${t}`), claim('2027-03-12', 'Berlin'))), Array(4).fill('yes'), 'the new day of one that was moved');
eq(['verlegt auf Donnerstag, den 14.10.2027', 'rescheduled to a new date: 14 October 2027', 'reporté au jeudi 14 octobre 2027', 'postponed to 14.10.2027'].map((t) => is(line(`Iron Vale, Berlin, 12.03.2027 ${t}`), claim('2027-03-12', 'Berlin'))), Array(4).fill('cancelled'), 'and the old one');
eq(is(line('12.03.2027 Ashen Crown, Berlin – ABGESAGT', 'Clubs'), claim('2027-03-12', 'Berlin')), 'artist', 'another band\'s is cancelled there on the same day');
eq(is(own.replace('ausverkauft', 'abgesagt'), claim('2027-03-12', 'Berlin'), OWN), 'yes', 'another concert is cancelled');

console.log('— a line of text —');
const text = (t: string) => page('Iron Vale on tour', `<p>${t}</p>`);
eq([is(text('12.03. Berlin 13.03. Hamburg 14.03. Leipzig'), claim('2027-03-13', 'Hamburg')), is(text('12.03. Berlin 13.03. Hamburg 14.03. Leipzig'), claim('2027-03-13', 'Berlin'))], ['yes', 'not beside'], 'the city behind the day');
eq([is(text('Berlin 12.03. Hamburg 13.03. Leipzig 14.03.'), claim('2027-03-13', 'Hamburg')), is(text('Berlin 12.03. Hamburg 13.03. Leipzig 14.03.'), claim('2027-03-12', 'Hamburg'))], ['yes', 'not beside'], 'the city before it');
eq(is(text('The tour starts in London on 12 March 2027, followed by Leeds and Glasgow.'), claim('2027-03-12', 'Leeds')), 'not beside', 'the next stop');

eq([is(text('On tour: Berlin 12.03. • Hamburg 13.03. • Leipzig 14.03. Tickets at the door'), claim('2027-03-12', 'Berlin')), is(text('On tour: Berlin 12.03. • Hamburg 13.03. • Leipzig 14.03. Tickets at the door'), claim('2027-03-12', 'Hamburg'))], ['yes', 'not beside'], 'signs between them');
const evenings = page('Concerts', '<p>Iron Vale 12.03.2027 Berlin / Ashen Crown 13.03.2027 Hamburg</p>');
eq([is(evenings, claim('2027-03-12', 'Berlin')), is(evenings, claim('2027-03-13', 'Hamburg', { artist: 'Ashen Crown' })), is(evenings, claim('2027-03-12', 'Berlin', { artist: 'Ashen Crown' })), is(evenings, claim('2027-03-13', 'Hamburg'))], ['yes', 'yes', 'artist not beside', 'artist not beside'], 'the band of the next one');
eq(said(evenings, claim('2027-03-12', 'Berlin', { lineup: ['Ashen Crown'] })), { lastDay: false, venue: false, eventName: false, lineup: [] }, 'it doesn\'t play at this one either');
const flat = page('Clubs', '<div><b>Iron Vale</b>, Berlin 12.03.2027 <a>Tickets</a> <b>Ashen Crown</b>, Hamburg 13.03.2027 <a>Tickets</a></div>');
eq([is(flat, claim('2027-03-12', 'Berlin')), is(flat, claim('2027-03-13', 'Hamburg', { artist: 'Ashen Crown' })), is(flat, claim('2027-03-12', 'Berlin', { artist: 'Ashen Crown' })), is(flat, claim('2027-03-13', 'Hamburg'))], ['yes', 'yes', 'artist not beside', 'artist not beside'], 'band, city and day one after another, with buttons between them');
const yearOnly = page('Iron Vale on tour', '<ul><li><time datetime="2028-01-15T00:00:00Z">15 January</time> Berlin</li><li><time datetime="2028-06-04">4 June</time> – <time datetime="2028-06-06">6 June</time> Bonn</li></ul>');
eq([is(yearOnly, claim('2028-01-15', 'Berlin')), is(yearOnly, claim('2028-06-04', 'Bonn')), is(yearOnly, claim('2027-01-15', 'Berlin'))], ['yes', 'yes', 'another year'], 'a year only machines are told: of midnight, and of two days');
const at = (time: string, shown: string) => page('Iron Vale on tour', `<ul><li><time datetime="${time}">${shown}</time> <span>Berlin</span></li><li>20.03.2027 Bonn</li></ul>`);
eq([is(at('2027-03-12T23:00:00.000Z', '13.03.2027'), claim('2027-03-13', 'Berlin')), is(at('2027-03-12T23:00:00.000Z', '13.03.2027'), claim('2027-03-12', 'Berlin')), is(at('2027-03-13T20:00:00+01:00', 'Samstag'), claim('2027-03-13', 'Berlin')), is(at('2028-03-13', '13. März'), claim('2028-03-13', 'Berlin'))], ['yes', 'day', 'yes', 'yes'], 'a time for machines: midnight told in UTC is the day before, and the year may only be there');
const chicago = page('Tickets', '', '<script type="application/ld+json">{"@type":"MusicEvent","name":"Iron Vale","startDate":"2027-03-13T01:00:00Z","location":{"name":"Metro","address":"Chicago"}}</script>');
eq(is(chicago, claim('2027-03-13', 'Chicago')), 'day', 'an evening in America is the next day in UTC');

console.log('— the ticket link —');
const row = (...cells: string[]) => `<li>${cells.join(' ')}</li>`;
const link = (n: string, label = 'Tickets') => `<a href="${n}">${label}</a>`;
const T = 'https://www.ticketmaster.de/event/';
const list = (...rows: string[]) => page('Iron Vale: Tour 2027', `<ul>${rows.join('')}</ul>`);
const after = list(row('12.03. Berlin', link(`${T}1`)), row('13.03. Hamburg', link(`${T}2`)), row('14.03. Leipzig'));
eq([ticket(after, claim('2027-03-12', 'Berlin')), ticket(after, claim('2027-03-13', 'Hamburg')), ticket(after, claim('2027-03-14', 'Leipzig'))], [`${T}1`, `${T}2`, 'none'], 'THE BUTTON AFTER THE DATE, and none where there is none');
const before = list(row(link(`${T}1`), '12.03. Berlin'), row(link(`${T}2`), '13.03. Hamburg'), row('14.03. Leipzig'));
eq([ticket(before, claim('2027-03-12', 'Berlin')), ticket(before, claim('2027-03-13', 'Hamburg')), ticket(before, claim('2027-03-14', 'Leipzig'))], [`${T}1`, `${T}2`, 'none'], 'THE BUTTON BEFORE THE DATE');
const two = page('Iron Vale: Tour 2027', `<div>12.03. Berlin ${link(`${T}1`)} 13.03. Hamburg ${link(`${T}2`)}</div>`);
eq([ticket(two, claim('2027-03-12', 'Berlin')), ticket(two, claim('2027-03-13', 'Hamburg'))], ['none', 'none'], 'TWO DATES IN ONE ROW: nobody can tell whose link it is');
const sold = page('Iron Vale – Berlin, 12.03.2027 – Tickets', '<h1>Iron Vale</h1><p>12.03.2027 Berlin, Halle am Ufer</p><p>ab 39,90 €</p>');
eq([ticket(sold, claim('2027-03-12', 'Berlin'), 'https://www.eventim.de/event/iron-vale-1'), ticket(sold, claim('2027-03-12', 'Berlin'))], ['https://www.eventim.de/event/iron-vale-1', 'none'], 'A PAGE THAT IS ITSELF THE SHOP\'S, and one that isn\'t');
eq(ticket(shop, claim('2027-03-12', 'Berlin'), SHOP), 'https://www.eventim.de/event/iron-vale-1', 'a shop\'s list leads to the ticket');
eq(ticket(shop.replace(/<a [^>]*>/g, ''), claim('2027-03-12', 'Berlin'), SHOP), 'none', 'but isn\'t one itself');
eq(ticket(italian, claim('2027-03-12', 'Milano')), 'https://www.ticketone.it/event/99', 'the offer told to machines');
const refused = (href: string, label?: string) => ticket(list(row('12.03. Berlin', link(href, label)), row('13.03. Hamburg')), claim('2027-03-12', 'Berlin'));
eq(['https://www.viagogo.com/x', 'https://bandname.us1.list-manage.com/subscribe', 'https://www.songkick.com/concerts/1', 'http://www.eventim.de/1', 'javascript:buy()', 'https://user:word@www.eventim.de/1', 'https://www.facebook.com/events/1'].map((h) => refused(h)), Array(7).fill('none'), 'second hand, a newsletter, a closed site, no https, a script, a password, a network');
eq([refused('https://halle.example/12', 'Karten kaufen'), refused('https://halle.example/12', 'Mehr dazu'), refused('/shows/12', 'Tickets')], ['https://halle.example/12', 'none', 'none'], 'a site nobody knows as a shop: only by the word on the link, and not a list\'s own page');

console.log('— only what the page says —');
eq(said(after, claim('2027-03-12', 'Berlin', { venue: 'Halle am Ufer', eventName: 'Spring of Iron', lastDay: '2027-03-13', lineup: ['Ashen Crown'] })), { lastDay: false, venue: false, eventName: false, lineup: [] }, 'nothing of a claim is taken for said');
eq(said(own, claim('2027-03-12', 'Berlin', { venue: 'Große Freiheit 36' }), OWN), { lastDay: false, venue: false, eventName: false, lineup: [] }, 'a venue of another row isn\'t');
eq(said(own, claim('2027-03-13', 'Hamburg', { venue: 'Grosse Freiheit 36' }), OWN), { lastDay: false, venue: true, eventName: false, lineup: [] }, 'another spelling is');

console.log('— odd pages —');
eq([is('', claim('2027-03-12', 'Berlin')), is('<', claim('2027-03-12', 'Berlin')), is('{"a":1}', claim('2027-03-12', 'Berlin'))], ['day', 'day', 'day'], 'nothing in it');
eq(is(page('Iron Vale', '<script>var x = "12.03.2027 Berlin"</script><template><p>12.03.2027 Berlin</p></template>'), claim('2027-03-12', 'Berlin')), 'day', 'what nobody sees');
eq(is(page('Iron Vale', `${'<div>'.repeat(20_000)}12.03.2027 Berlin`), claim('2027-03-12', 'Berlin')), 'yes', 'nested deeper than any stack');
// The processor's time, not the clock's: the other tests run beside this one.
const quick = (what: string, html: string) => {
  const from = process.cpuUsage();
  let how = '';
  try { is(html, claim('2027-03-12', 'Berlin')); } catch (e) { how = e instanceof RangeError ? '' : String(e); }
  const { user, system } = process.cpuUsage(from);
  const ms = Math.round((user + system) / 1000);
  eq(how || (ms < 15_000 ? 'quick' : `${ms} ms`), 'quick', what);
};
const tags = Array.from({ length: 2000 }, (_, i) => `<b id=${i}>`).join('');
quick('elements that multiply', page('x', `<p>${tags}${'x<p>'.repeat(100_000)}`));
quick('dates without end', page('Iron Vale', `<h1>Iron Vale ${'x'.repeat(500_000)}</h1>${'<p>Iron Vale 12.03. Berlin</p>'.repeat(50_000)}`));
quick('headings without end', page('Iron Vale', `${'<h1>x</h1>'.repeat(150_000)}${'Iron Vale, 12.03. Berlin, '.repeat(80_000)}`));
quick('times inside times', page('Iron Vale', `${'<time datetime="2027-06-15">1.1. '.repeat(240)}${'1.1. '.repeat(300_000)}`));
quick('one line of them', page('Iron Vale', 'Iron Vale 12.03. Berlin 13.03. Hamburg '.repeat(40_000)));
quick('data for machines that doesn\'t end', page('x', `<script type="application/ld+json">{"@type":"Event","startDate":"${'T12:00'.repeat(100_000)}"}--> ${' '.repeat(1_000_000)}x</script>`));

console.log('— where a concert that isn\'t on its day has gone —');
{
  const others = (html: string, c: Claim, url = OWN) => otherDays(c, readPage(html, url, ON), ON);
  const was = (city: string, venue?: string, day = '2027-02-01') => claim(day, city, { venue });
  eq([others(own, was('Hamburg', 'Große Freiheit 36')), others(own, was('Hamburg'))], [['2027-03-13'], ['2027-03-13']], 'the other day in its house; without a house, in the city');
  eq(others(own, was('Hamburg', 'Molotow')), [], 'another house there: another show');
  eq(others(own, was('Leipzig')), [], 'a city that isn\'t there');
  eq(others(own, was('Berlin', 'Halle am Ufer', '2027-03-12')), [], 'its own day is none');
  const list = (...rows: string[]) => page('Iron Vale – Official Website', `<h1>Tour</h1>${rows.map((r) => `<div>${r}</div>`).join('')}`);
  eq(others(list('01.12.2026 Berlin, Lido', '05.05.2027 Berlin, Lido', '06.05.2027 Berlin, Lido'), was('Berlin', 'Lido')), ['2027-05-05', '2027-05-06'], 'all of them, but none that is over');
  eq(otherDays(was('Berlin', 'Lido'), readPage(list('05.05.2027 Ashen Crown, Berlin, Lido').replaceAll('Iron Vale', 'Lido Berlin'), 'https://lido.example/', ON), ON), [], 'of another band');
  const long = list(...Array.from({ length: 400 }, (_, i) => `${String(i % 28 + 1).padStart(2, '0')}.${String(i % 12 + 1).padStart(2, '0')}.2027 Berlin, Lido`));
  const start = performance.now();
  others(long, was('Berlin', 'Lido'));
  const took = performance.now() - start;
  eq(took < 5_000, true, `a page of 400 days takes ${Math.round(took)} ms`);
}

async function several() {
  console.log('— a claim and its pages —');
  const pages: Record<string, Opened> = {
    a: { kind: 'page', url: 'https://a.example/', on: ON, html: after },
    a2: { kind: 'page', url: 'https://a.example/', on: ON, html: after },
    b: { kind: 'page', url: 'https://b.example/', on: ON, html: own.replace('12.03.', '12.03. Iron Vale') },
    none: { kind: 'page', url: 'https://c.example/', on: ON, html: news.replace(/Berlin/g, 'Bonn') },
    off: { kind: 'page', url: 'https://e.example/', on: ON, html: line('Iron Vale, 12.03.2027 Berlin – ABGESAGT') },
    others: { kind: 'page', url: 'https://f.example/', on: ON, html: line('12.03.2027 Ashen Crown, Berlin – ABGESAGT', 'Clubs') },
    gone: { kind: 'unopened', why: 'HTTP 404', again: false },
    busy: { kind: 'unopened', why: 'HTTP 503', again: true },
    huge: { kind: 'page', url: 'https://d.example/', on: ON, html: page('x', `<p>${tags}${'x<p>'.repeat(10_000)}`) },
  };
  const opened: string[] = [];
  const read = reader(undefined, async (url) => { opened.push(url); return pages[url]; });
  const c = claim('2027-03-12', 'Berlin', { venue: 'Halle am Ufer' });
  eq(await verify(c, ['a', 'b'], read), { kind: 'confirmed', pages: ['https://a.example/', 'https://b.example/'], said: { lastDay: false, venue: true, eventName: false, lineup: [] }, ticketUrl: `${T}1` }, 'two pages: each adds what it says');
  const same = await verify(c, ['a', 'a2'], read);
  eq(same.kind === 'confirmed' && same.pages, ['https://a.example/'], 'two addresses of one page are one');
  eq([await verify(c, ['a', 'off'], read), await verify(c, ['off', 'a'], read)], Array(2).fill({ kind: 'not there', missing: 'cancelled' }), 'one page says it is cancelled, another hasn\'t noticed');
  eq((await verify(c, ['a', 'others'], read)).kind, 'confirmed', 'another band\'s cancelled concert says nothing about this one');
  eq(await verify(c, ['none', 'gone'], read), { kind: 'not there', missing: 'city' }, 'a page without it, and one that is gone');
  eq(await verify(c, ['none', 'busy'], read), { kind: 'unopened', why: 'HTTP 503', again: true }, 'one that can\'t be opened now may have it');
  eq((await verify(c, ['busy', 'a'], read)).kind, 'confirmed', 'another page is enough');
  eq(await verify(c, ['gone', 'busy'], read), { kind: 'unopened', why: 'HTTP 503', again: true }, 'no page opened: the reason that may pass');
  eq(await verify(c, [], read), { kind: 'unopened', why: 'no page named', again: false }, 'no page at all');
  eq(await verify(c, ['huge'], read), { kind: 'unopened', why: 'made of too much', again: false }, 'a page made of too much');
  eq((await verify(c, ['none', 'gone', 'huge', 'a'], read)).kind, 'not there', 'only the first three are read');
  eq(opened.length, new Set(opened).size, 'each page is opened once');
}

void several().then(() => {
  console.log(`\n${passed} passed, ${bad} failed`);
  process.exit(bad ? 1 : 0);
});
