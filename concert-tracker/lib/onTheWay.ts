/** What to say of countries nobody had before (lib/newCountries.ts). For the browser, too. */
const list = new Intl.ListFormat('en', { type: 'conjunction' });
export const onTheWay = (names: string[]): string => `We haven't looked for concerts in ${list.format(names)} yet. They come with the next search, usually within half a day.`;
