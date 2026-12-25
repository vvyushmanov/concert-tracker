/** The steps of the first sign-in's setup (#198), in order. `more` is only there for whom it has something (#359, lib/setupMore.ts). */
export const STEPS = ['city', 'countries', 'artists', 'news', 'more'] as const;
export type Step = (typeof STEPS)[number];
export const isStep = (v: unknown): v is Step => STEPS.includes(v as Step);
