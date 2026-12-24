/** The first `max` characters of a text, as a VARCHAR counts them. slice() counts an emoji as two, and can leave half of it. */
export const cut = (text: string, max: number): string => Array.from(text).slice(0, max).join('');
