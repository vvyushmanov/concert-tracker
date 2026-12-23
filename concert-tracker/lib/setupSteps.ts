/** The steps of the first sign-in's setup (#198), in order. */
export const STEPS = ['city', 'countries', 'artists', 'news'] as const;
export type Step = (typeof STEPS)[number];
export const isStep = (v: unknown): v is Step => STEPS.includes(v as Step);
