/**
 * What an artist is called (#350): whom a typed name means of those MusicBrainz has, under which of their names we keep
 * them, and which others pages know them by. Pure.
 *
 * Its aliases are of three kinds. The name an artist has in a language ("Okean Elzy" in English) is as good as the main
 * one. Search hints are other people's misspellings, and a legal name is on no poster: they tell who is meant, no more.
 */
import { normalizeName, type Candidate } from '@/lib/providers/musicbrainz';

export interface Alias {
  name: string;
  /** What they are called in a language, and which one: "en". */
  language: string | null;
}
/** An artist as MusicBrainz has them. */
export interface Named {
  name: string;
  aliases: Alias[];
}

const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Georgian', 'Armenian', 'Hebrew', 'Arabic', 'Hangul', 'Thai', 'Devanagari'].map((name) => ({ name, letters: new RegExp(`\\p{Script=${name}}`, 'u') }));
/** The alphabet of its first letter. A name without letters ("!!!") is as good as a Latin one: everybody writes it like that. */
export function scriptOf(name: string): string {
  const letter = /\p{L}/u.exec(name)?.[0];
  return letter ? SCRIPTS.find((s) => s.letters.test(letter))?.name ?? 'other' : 'Latin';
}

/** So many are shown to choose from. */
export const MOST_CHOICES = 5;

/**
 * Who may be meant, the likeliest first: whoever has exactly this name, then whoever has it as another one. Its score
 * doesn't do that: of the band Harbour it says 78, of three people of that surname more. Only without any of them
 * those with a name that is like it.
 * `isSure`: there is one of that name, and nobody whom it knows better by it. "Metalica" is a parody, and what people
 * type who mean Metallica.
 */
export function choicesOf(typed: string, candidates: Candidate[]): { choices: Candidate[]; isSure: boolean } {
  const wanted = normalizeName(typed);
  const byScore = [...new Map(candidates.map((c) => [c.id, c])).values()].sort((a, b) => b.score - a.score);
  const named = byScore.filter((c) => normalizeName(c.name) === wanted);
  const also = byScore.filter((c) => !named.includes(c) && c.aliases.some((a) => normalizeName(a.name) === wanted));
  const choices = named.length + also.length > 0 ? [...named, ...also] : byScore;
  return { choices: choices.slice(0, MOST_CHOICES), isSure: named.length === 1 && also.every((c) => c.score < named[0].score) };
}

/**
 * The name we keep: their main one. Who writes it in letters the user didn't type has a second one, "Mgzavrebi" for
 * მგზავრები, and the user can read that. But Metallica is Metallica in every country.
 */
export function nameFor(typed: string, { name, aliases }: Named): string {
  const script = scriptOf(typed);
  if (scriptOf(name) === 'Latin' || scriptOf(name) === script) return name;
  const readable = aliases.filter((a) => a.language !== null && scriptOf(a.name) === script);
  return (readable.find((a) => normalizeName(a.name) === normalizeName(typed)) ?? readable.find((a) => a.language!.startsWith('en')) ?? readable[0])?.name ?? name;
}

const MOST_NAMES = 4;
const LONGEST = 100;
/** Two letters are on every page. A name of two signs is one in Chinese, but nobody looks for concerts there by it. */
const FEWEST_LETTERS = 3;

/**
 * What else pages call an artist we keep as `ours`. Only of somebody whose main name isn't Latin: everybody else is
 * written like that wherever they play, and a name in Japanese would only be in the way of the question.
 */
export function otherNames(ours: string, { name, aliases }: Named): string[] {
  if (scriptOf(name) === 'Latin') return [];
  const all = new Map([name, ...aliases.filter((a) => a.language !== null).map((a) => a.name)].map((n) => [normalizeName(n), n]));
  all.delete(normalizeName(ours));
  return [...all.values()].filter((n) => n.length <= LONGEST && (n.match(/\p{L}/gu)?.length ?? 0) >= FEWEST_LETTERS).slice(0, MOST_NAMES);
}
