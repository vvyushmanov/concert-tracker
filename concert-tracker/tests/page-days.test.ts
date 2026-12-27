/**
 * The days a page names (lib/pageCheck/days.ts): how the languages and sites write them, and which numbers
 * aren't days. No database, no network.
 *
 *   npx tsx tests/page-days.test.ts
 */
import { findDays, isThatDay } from '@/lib/pageCheck/days';
import { fold } from '@/lib/sameShow';

let passed = 0;
let bad = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  g === w ? passed++ : bad++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${g}\n       want ${w}`);
};
/** Every day in short: "12.3.2027", "12.3." without a year, "3.4.|4.3." where both are possible, "4.6.-6.6.2027" for one event. */
const read = (text: string) => findDays(text.split('\n').map(fold).join('\n'));
const days = (text: string) => read(text).map(({ ends }) => ends.map(({ options, year }) => options.map(([d, m]) => `${d}.${m}.${year ?? ''}`).join('|')).join('-'));
const is = (text: string, day: string) => read(text).map((d) => isThatDay(d, day));

console.log('— one day, as the languages write it —');
for (const text of ['12.03.2027', '12. 3. 2027', '12/03/2027 13/03/2027', '2027-03-12', '2027. 3. 12.', '12.03.27', '12 March 2027', 'March 12, 2027', 'Mar 12th, 2027', '12th of March 2027', 'FRI 12 MAR 2027',
  'Fr., 12. März 2027', 'vendredi 12 mars 2027', 'viernes, 12 de marzo de 2027', 'venerdì 12 marzo 2027', 'sexta-feira, 12 de março de 2027', '12 maart 2027', 'pátek 12. března 2027', 'piątek, 12 marca 2027',
  '2027. március 12.', '12 Mart 2027 Cuma', 'пятница, 12 марта 2027', '12 март 2027 г.', '12. marts 2027', '12. maaliskuuta 2027', '12 martie 2027', '12. ožujka 2027', 'Παρασκευή 12 Μαρτίου 2027', '12 მარტი 2027', '12 березня 2027']) {
  eq(days(text)[0], '12.3.2027', text);
}
eq(days('1er mars 2027'), ['1.3.2027'], 'the first of a month in French');
eq([days('12.03. Berlin'), days('FR 12.03. | Berlin'), days('Fri 12 Mar Berlin')], [['12.3.'], ['12.3.'], ['12.3.']], 'without a year');
eq(days('MAR\n12\nFRI\nBerlin'), ['12.3.'], 'a calendar sheet, its parts in elements of their own');
eq(days('12\nMar\n2027'), ['12.3.2027'], 'and the other way round');

console.log('— which number is the month —');
eq(days('03/04/2027'), ['3.4.2027|4.3.2027'], 'nobody can tell from 03/04');
eq(days('03/04/2027, 03/14/2027'), ['4.3.2027', '14.3.2027'], '03/14 on the same page tells');
eq(days('03/04/2027, 14/03/2027'), ['3.4.2027', '14.3.2027'], '14/03 does, too');
eq(days('03/14/2027, 02/02/2027')[1], '2.2.2027', 'the same twice needs no telling');
eq([days('5 May Berlin, Blink 27 March 18')[1], days('May 5 Berlin, Blink 27 March 18')[1]], ['27.3.', '18.3.'], 'a number on each side of the month: as the other dates have it');

console.log('— several days —');
eq(days('4-6 June 2027'), ['4.6.2027-6.6.2027'], '4-6 June');
eq(days('June 4-6, 2027'), ['4.6.2027-6.6.2027'], 'June 4-6');
eq(days('Fri - Sun\n04 - 06\nJun'), ['4.6.-6.6.'], 'with the days of the week before');
eq(days('30.06. - 03.07.2027'), ['30.6.2027-3.7.2027'], 'over the end of a month: the first has the year of the last');
eq(days('30 December - 2 January 2028'), ['30.12.2027-2.1.2028'], 'and over the end of a year the one before');
eq(days('28. und 29.07.2027'), ['28.7.2027-29.7.2027'], 'two evenings');
eq(days('du 17 au 20 juin 2027'), ['17.6.2027-20.6.2027'], 'in French');
eq(is('4-6 June 2027', '2027-06-05'), ['no'], 'a day between isn\'t named: which day a band plays is another question');

console.log('— the year —');
eq(is('12 March 2026', '2027-03-12'), ['other year'], 'last year\'s');
eq(is('12 March', '2027-03-12'), ['yes, without a year'], 'none');
eq(is('Fri 12 March', '2027-03-12'), ['yes, without a year'], 'none, and the day of the week is right');
eq(is('Thu 12 March', '2027-03-12'), ['other year'], 'none, and the day of the week is another year\'s');
eq(days('Tour 2027\nMarch 14\nBerlin'), ['14.3.'], 'a year in the line above belongs to that line');
eq(is('Lisbon (PT) Fr. 12.03.', '2027-03-12'), ['yes, without a year'], 'the short names of the days');
eq(read('Lyon (FR)\n21 October').map((d) => d.weekdays), [undefined], 'a country in brackets isn\'t a Friday');

console.log('— names that look like a month —');
eq([days('04/15 – San Diego, CA'), days('Mar 12 San Francisco'), days('12.03. San Sebastián'), days('12.03. August Burns Red')], [['15.4.'], ['12.3.'], ['12.3.'], ['12.3.']], 'San Diego, and August Burns Red');
eq([days('12/13 March'), days('28.-29. August 2027')], [['12.3.-13.3.'], ['28.8.2027-29.8.2027']], 'two days of a month still are');

eq([days('25 €\n13.03.'), days('25 zł\n13.03. Kraków'), days('25\n€\n13.03.'), days('€\n27.10'), days('$\n27.10')], [['13.3.'], ['13.3.'], ['13.3.'], [], []], 'the price of the row before');

console.log('— a list with the month as its heading —');
const news = 'Tour dates\nAPRIL\n2 – Manchester, Hall\n3 – London, Arena\nMAY\n7 – Munich, Zenith\n9 – Vienna, Gasometer';
eq(days(news), ['2.4.', '3.4.', '7.5.', '9.5.'], 'the day before the town');
eq(days('APRIL\nManchester – 2\nLondon – 3\nMAY\nMunich – 7'), ['2.4.', '3.4.', '7.5.'], 'the day behind it, and a month with one evening');
eq(days('March 2027:\n29. Dublin\n31. Glasgow\nApril 2027:\n1. Leeds'), ['29.3.2027', '31.3.2027', '1.4.2027'], 'with the year');
eq(days('März\n3 & 4: Berlin\n6: Hamburg'), ['3.3.-4.3.', '6.3.'], 'two evenings in one town');
eq(days('MARCH\n29\n–\nDublin\n31\n–\nGlasgow'), ['29.3.', '31.3.'], 'its parts in elements of their own');
eq(days('Juli 2027\nSa\n31\nLeipzig\nAugust 2027\nSo\n1\nDresden'), ['31.7.2027', '1.8.2027'], 'with the day of the week, one evening a month');
eq(days('Juli 2027\nMo\n31\nLeipzig'), [], 'but not with one that is wrong');
eq(is(news, '2027-04-07'), ['no', 'no', 'no', 'no'], 'a day of one month isn’t taken for another month’s');
eq([days('3 – London'), days('APRIL\n3 – London'), days('APRIL\n5 – Fünf\n3 – Drei')], [[], ['3.4.'], ['5.4.']], 'a number alone is no day, and neither are two that go down');
eq(days('News\nMay\n1. Song\n2. Other\n' + 'Text\n'.repeat(20) + '3. Third'), ['1.5.', '2.5.'], 'and what stands far below isn’t in the list any more');
eq(days('MAR\n12\nFRI\nBerlin\nMAR\n14\nSUN\nHamburg'), ['12.3.', '14.3.'], 'calendar sheets are read as before');
eq(days('JUN\n20\nSUN\nHurricane\n4-day pass\nJUN\n24\nTHU\nWerchter\n2 – Extra\n5 – Extra'), ['20.6.', '24.6.'], 'whatever stands below them');
eq(days('April\n12.04. Berlin\n14.04. Hamburg'), ['12.4.', '14.4.'], 'whole dates below a heading, too');
eq(days('MARCH\n29 — Dublin\n31 — Glasgow'), ['29.3.', '31.3.'], 'with a long dash');
eq(days('MARCH\n29 – Dublin\nEinlass: 18:30\nBeginn: 19:30\n31 – Glasgow\nEinlass: 18:30\nBeginn: 19:30\nTickets: 25'), ['29.3.', '31.3.'], 'the minutes of a door time are no day');
eq(days('Iron Vale\n12\nMAR\nBerlin, Lido\nEinlass: 18:30\nBeginn: 19:30\nReihe – 3\nReihe – 4'), ['12.3.'], 'nor is anything below a single date');
eq(days('March 2027\n12.03.2027\nBerlin\nPlatz – 3\nPlatz – 4\n13.03.2027\nHamburg\nPlatz – 5'), ['12.3.2027', '13.3.2027'], 'nor between whole dates');
eq(days('MARCH\nThu\n12 – Berlin\nFri\n13 – Hamburg'), ['12.3.', '13.3.'], 'the day of the week in the line above');
eq(is('MARCH\nThu\n12 – Berlin\nFri\n13 – Hamburg', '2027-03-12'), ['other year', 'no'], 'tells last year’s tour');
eq(days('Juli 2027\nMo\n31 – Leipzig\nAugust 2027\nSo\n1 – Ulm\nSa\n7 – Bonn'), ['1.8.2027', '7.8.2027'], 'or that the number is none');
const spanish = 'OCTUBRE\nLUN\n11 – Bilbao\nMAR\n12 – Madrid\nMIÉ\n13 – Barcelona\nJUE\n14 – Sevilla';
eq([days(spanish), days(spanish.replace('LUN\n11 – Bilbao\n', ''))], [['11.10.', '12.10.', '13.10.', '14.10.'], ['12.10.', '13.10.', '14.10.']], '"MAR" is a Tuesday in Spanish');
eq(days('FEB\nSat\n27 – Ulm\nSun\n28 – Bonn\nMAR\n1 – Kiel\nTue\n2 – Hof'), ['27.2.', '28.2.', '1.3.', '2.3.'], 'and a month where the days begin again');

eq(days('MARCH\nMarch 12 – 14\nUlm\nMarch 20 – 21'), ['12.3.-14.3.', '20.3.-21.3.'], 'a date in the line is no town');
eq(days('March\nApril\nMay\nFri 12 March\nBerlin\nSat 13 March 2027\nHamburg'), ['12.3.', '13.3.2027'], 'nor is one with the day of the week, below a row of months');
eq([days('MARCH\nMar 12 – Berlin\nMar 14 – Hamburg'), is('MARCH\nMar 12 – Berlin\nMar 14 – Hamburg', '2027-03-12')], [['12.3.', '14.3.'], ['yes, without a year', 'no']], '"Mar 12" is no Tuesday');
eq(days('April 2027\n2 – Manchester\n3 – London, The O2\nMay 2027\n7 – Munich\n9 – Vienna'), ['2.4.2027', '3.4.2027', '7.5.2027', '9.5.2027'], 'a number at the end of the line above a month');
eq([days('MARCH 2027\n29 – Paris\nFR\n31 – Lyon'), is('MARCH\n29 – Paris\nFR\n31 – Lyon', '2027-03-31')], [['29.3.2027', '31.3.2027'], ['no', 'yes, without a year']], '"FR" is a country, too');
eq(days('Mon\n10:00 – 18:00\nFEB\n2 – Ulm\n5 – Bonn\nMAR\n12 – Kiel\n14 – Hof'), ['2.2.', '5.2.', '12.3.', '14.3.'], 'opening hours say nothing about "MAR"');
eq([days('MARS\n29 : Paris\n31 : Lyon'), days('MARCH\n29\n:\nDublin\n31\n:\nGlasgow')], [['29.3.', '31.3.'], ['29.3.', '31.3.']], 'a colon by itself');
eq(days('OCTUBRE\nLun 11 – Bilbao\nMar 12 – Madrid\nMié 13 – Barcelona\nJue 14 – Sevilla'), ['11.10.', '12.10.', '13.10.', '14.10.'], 'a Tuesday in the line, among other days of the week');
eq(days('OCTUBRE\nLUN\n11 – Bilbao\nMIÉ\n13 – Barcelona\nNOVIEMBRE\nMAR\n2 – Madrid'), ['11.10.', '13.10.', '2.11.'], 'a Tuesday that is all a month has');
eq(days('OCTUBRE\nMAR\n5 – Madrid\nMAR\n12 – Bilbao\nMIÉ\n20 – Sevilla'), ['5.10.', '12.10.', '20.10.'], 'and one after the other');
eq(days('JULI\nFr\n16\n25. Rockharz Open Air\nBallenstedt\nSa\n31\nLeipzig\nAUGUST\nSo\n1\nDresden\nFr\n6\nUlm'), ['16.7.', '25.7.', '31.7.', '1.8.', '6.8.'], 'the number of a festival costs no other day');
eq(days('MARCH\nDublin\nSat 27\nGlasgow\nSun 28\nAPRIL\nLeeds\nThu 1\nYork\nFri 2'), ['27.3.', '28.3.', '1.4.', '2.4.'], 'the town above its day');
eq(days('Wed\n31\nMAR\nBerlin\nThu\n1\nAPR\nUlm\nFri\n2\nAPR\nBonn'), ['31.3.', '1.4.', '2.4.'], 'but a month below each day is that day’s');
eq(days('MAI\nParis – 3\nLondon, The O2 – 24\nJUNI\nParis – 9\nBari – 25'), ['3.5.', '24.5.', '9.6.', '25.6.'], 'nor does "The O2" with the next month below it');
eq(days('JUNE\n21 – London\nFR\nJULY\n5 – York\n14 – Marburg'), ['21.6.', '5.7.', '14.7.'], 'nor a country above a month');
eq(days('MARCH\n2 – Berlin\n12. bis 14. März\nHof\n20 – Ulm'), ['2.3.', '12.3.-14.3.'], 'a whole date in a row says that it is no such list');
eq(findDays('march\n3 & 4: berlin\n06: hamburg').map((d) => [d.from, d.to]), [[6, 11], [20, 22]], 'where each of them ends');

console.log('— no day —');
for (const text of ['19.30 Uhr', 'um 20.15', 'Doors 7:30 pm', '€ 27.10', '£27.10', 'EUR 20.11', '27.10 €', '27.10 zł', 'um 20.10', 'kl. 19.10', '20.10 Uhr', '21:30', '1.10.4', '31.02.2027', '45.13.', 'Halle 7', '5 out of 10', 'Section 12 on sale', '192.168.10.12', '10.000 fans', '+49 30 12 34 56']) {
  eq(days(text), [], text);
}

console.log('— a page from outside can\'t keep it busy —');
for (const [what, text] of [['numbers', '1.1.'.repeat(250_000)], ['a list of days', '1 & 2 & 3 & '.repeat(80_000)], ['months', 'march '.repeat(200_000)], ['no spaces', '9'.repeat(1_000_000)], ['spaces', `12${' '.repeat(1_000_000)}march`],
  ['a list by months', `march\n${'1 – a\n'.repeat(160_000)}`], ['headings', 'march\n'.repeat(160_000)], ['a long line of signs', `march\na${' –'.repeat(500_000)}`]]) {
  const from = Date.now();
  findDays(text);
  const ms = Date.now() - from;
  eq(ms < 5_000, true, `${what}${ms < 5_000 ? '' : `: ${ms} ms`}`);
}

console.log(`\n${passed} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
