export const WEIGHT_KEYS = ["related", "review", "lowExposure", "random"] as const;
export type Weights = Record<(typeof WEIGHT_KEYS)[number], number>;
export type NotePreference = "normal" | "important" | "less";

export const DEFAULT_WEIGHTS: Readonly<Weights> = { related: 40, review: 30, lowExposure: 20, random: 10 };

export function validatedWeights(value: unknown): Weights {
  const weights = { ...DEFAULT_WEIGHTS };
  if (!value || typeof value !== "object") return weights;
  for (const key of WEIGHT_KEYS) {
    const weight = (value as Partial<Weights>)[key];
    if (typeof weight === "number" && Number.isFinite(weight)) {
      weights[key] = Math.round(Math.max(0, Math.min(100, weight)));
    }
  }
  return weights;
}

export function normalizeWeights(weights: Readonly<Weights>): Weights {
  const sum = WEIGHT_KEYS.reduce((total, key) => total + weights[key], 0);
  if (!sum) return { related: 0, review: 0, lowExposure: 0, random: 1 };
  return {
    related: weights.related / sum,
    review: weights.review / sum,
    lowExposure: weights.lowExposure / sum,
    random: weights.random / sum,
  };
}

export function notePreference(value: unknown): NotePreference {
  return value === "important" || value === "less" ? value : "normal";
}

export function preferenceWeight(preference: NotePreference | undefined): number {
  if (preference === "important") return 1.5;
  if (preference === "less") return 0.25;
  return 1;
}
