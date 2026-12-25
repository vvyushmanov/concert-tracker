/**
 * What an artist is called (lib/artistNames.ts): the answers are those MusicBrainz has given for these names. No database, no network.
 *
 *   npx tsx tests/artist-names.test.ts
 */
import { choicesOf, nameFor, otherNames, scriptOf, type Alias } from '@/lib/artistNames';
import { profileRow } from '@/lib/concertSearch/profile';
import type { Candidate } from '@/lib/providers/musicbrainz';

let passed = 0;
let failed = 0;
const eq = (got: unknown, want: unknown, m: string) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  g === w ? passed++ : failed++;
  console.log(g === w ? `  ✅ ${m}` : `  ❌ ${m}\n       got  ${g}\n       want ${w}`);
};

const hint = (name: string): Alias => ({ name, language: null });
let ids = 0;
const one = (name: string, score: number, ...aliases: Alias[]): Candidate => ({ id: `${++ids}`, name, score, aliases, about: null });
const okean = { name: 'Океан Ельзи', aliases: [{ name: 'Океан Эльзы', language: 'ru' }, hint('Okean Elsi'), hint('Okean Elzi'), { name: 'Okean Elzy', language: 'en' }, hint('ОЕ')] };
const mgzavrebi = { name: 'მგზავრები', aliases: [{ name: 'Мгзавреби', language: 'ru' }, { name: 'Mgzavrebi', language: 'en' }] };
const monetochka = { name: 'Монеточка', aliases: [hint('Елизавета Андреевна Гырдымова'), hint('Лиза Монеточка'), { name: 'Monetochka', language: 'en' }] };
const metallica = { name: 'Metallica', aliases: [{ name: 'メタリカ', language: 'ja' }, hint('Metalica'), { name: 'Металлика', language: 'ru' }] };

console.log('— who may be meant —');
const who = (typed: string, ...all: Candidate[]) => { const { choices, isSure } = choicesOf(typed, all); return [choices.map((c) => `${c.name} ${c.score}`), isSure]; };
eq(who('Radiohead', one('Radiohead', 100), one('On a Friday', 57, hint('Radiohead')), one('radiohead 3', 49)), [['Radiohead 100', 'On a Friday 57'], true], 'the only one of that name is it, whoever else was once called that');
eq(who('gojira', one('Gojira', 100), one('Gojira', 80), one('Gojira', 79)), [['Gojira 100', 'Gojira 80', 'Gojira 79'], false], 'three of one name: the user chooses');
eq(who('Harbour', one('Derek Harbour', 100, hint('Harbour')), one('Michael Harbour', 97), one('HARBOUR', 78)), [['HARBOUR 78', 'Derek Harbour 100'], false], 'the band comes before a man of that surname, but it may be him');
eq(who('Metalica', one('Metallica', 100, hint('Metalica')), one('Metalica', 68)), [['Metalica 68', 'Metallica 100'], false], 'a typo that is somebody’s name is asked about');
eq(who('Die Artzte', one('Die Ärzte', 100, hint('Die Artzte'))), [['Die Ärzte 100'], false], 'by another name only: is it this one?');
eq(who('Bjork', one('Björk', 100), one('Hera Björk', 69)), [['Björk 100'], true], 'without its dots it is the same name');
eq(who('Iron Vael', one('Iron Vale', 60), one('Iron Vow', 71)), [['Iron Vow 71', 'Iron Vale 60'], false], 'nobody of that name: who is called something like it');
eq(who('Sleep Tokn'), [[], false], 'nobody at all');
const same = one('Gojira', 100);
eq(who('Gojira', same, same), [['Gojira 100'], true], 'one that comes twice is one');
eq(who('Gojira', ...Array.from({ length: 9 }, (_, i) => one('Gojira', 100 - i))), [[100, 99, 98, 97, 96].map((score) => `Gojira ${score}`), false], 'five are enough');

console.log('— under which name —');
eq([scriptOf('Mötley Crüe'), scriptOf('Океан'), scriptOf('მგზავრები'), scriptOf('!!!'), scriptOf('1349'), scriptOf('電')], ['Latin', 'Cyrillic', 'Georgian', 'Latin', 'Latin', 'other'], 'alphabets');
eq([nameFor('Mgzavrebi', mgzavrebi), nameFor('მგზავრები', mgzavrebi), nameFor('мгзавреби', mgzavrebi)], ['Mgzavrebi', 'მგზავრები', 'Мгзавреби'], 'in the letters the user has typed');
eq([nameFor('Okean Elzi', okean), nameFor('Океан Эльзы', okean)], ['Okean Elzy', 'Океан Ельзи'], 'but as they write it themselves');
eq([nameFor('Metalica', metallica), nameFor('Металлика', metallica), nameFor('メタリカ', metallica)], ['Metallica', 'Metallica', 'Metallica'], 'a Latin name is that everywhere');
eq(nameFor('Grdymova', monetochka), 'Monetochka', 'whatever the name was found by');
eq(nameFor('Kino', { name: 'Кино', aliases: [hint('Kino')] }), 'Кино', 'a misspelling is no name');

console.log('— what else pages call them —');
eq(otherNames('Mgzavrebi', mgzavrebi), ['მგზავრები', 'Мгзавреби'], 'in Georgia and in Russia');
eq(otherNames('Океан Ельзи', okean), ['Океан Эльзы', 'Okean Elzy'], 'and abroad');
eq(otherNames('Monetochka', monetochka), ['Монеточка'], 'no legal name, and no search hint');
eq(otherNames('Metallica', metallica), [], 'nobody needs Metallica in Japanese');
eq(otherNames('Ae', { name: 'Аэ', aliases: [{ name: 'Аэроплан', language: 'ru' }] }), ['Аэроплан'], 'two letters are on every page');
eq(otherNames('Много', { name: 'Имя', aliases: Array.from({ length: 9 }, (_, i) => ({ name: `Имя ${'а'.repeat(i + 1)}`, language: 'ru' })) }).length, 4, 'and not a whole list');

console.log('— what is kept of a profile —');
const row = (sites: string[], more = {}) => profileRow({ ...mgzavrebi, sites, about: null, ...more }, 'Mgzavrebi', 5);
eq(row(['https://www.facebook.com/mgz', 'ftp://mgz.example', 'https://mgz.example/']), { site: 'https://mgz.example/', about: null, names: '["მგზავრები","Мгзавреби"]', lookedUpAt: 5 }, 'their own site, not one on Facebook');
eq(row([], { about: 'x'.repeat(300) }).about?.length, 255, 'as much as fits');
eq(profileRow(null, 'Mgzavrebi', 5), { site: null, about: null, names: null, lookedUpAt: 5 }, 'nobody of that MBID: nothing');

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
