import type { Grade } from "./study.ts";

// FSRS-6 公开公式和默认参数。采用 8 位小数，便于与 ts-fsrs 对照。
// https://github.com/open-spaced-repetition/awesome-fsrs/wiki/The-Algorithm#fsrs-6
const W = [
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666,
  0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
] as const;
const RATING = { again: 1, hard: 2, good: 3 } as const;
const round = (x: number) => Math.round(x * 1e8) / 1e8;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const DECAY = -W[20];
const FACTOR = round(Math.pow(0.9, 1 / DECAY) - 1);
const MAX_DAYS = 36500;
export const DEFAULT_RETENTION = 90;

export interface Memory {
  stability: number; // 记忆保留率降至 90% 所需的天数
  difficulty: number;
}

export interface ReviewState extends Memory {
  reviewedAt: number;
  reviews: number;
  misses: number;
}

export interface Schedule {
  current: ReviewState;
  // 同一轮改评从原始状态计算，只需保留一份快照。
  before: ReviewState | null;
}

export function retentionPercent(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 80 && value <= 97
    ? value : DEFAULT_RETENTION;
}

function initialDifficulty(rating: number): number {
  return round(W[4] + 1 - Math.exp((rating - 1) * W[5]));
}

export function retrievability(memory: Memory, days: number): number {
  return round(Math.pow(1 + FACTOR * Math.max(0, days) / memory.stability, DECAY));
}

export function fsrsInterval(memory: Memory, target = DEFAULT_RETENTION): number {
  const multiplier = (Math.pow(retentionPercent(target) / 100, 1 / DECAY) - 1) / FACTOR;
  return clamp(Math.round(memory.stability * multiplier), 1, MAX_DAYS);
}

export function nextMemory(memory: Memory | null, grade: Grade, days: number): Memory {
  const rating = RATING[grade];
  if (!memory) return { difficulty: initialDifficulty(rating), stability: W[rating - 1]! };
  const { stability: s, difficulty: d } = memory;
  const change = round(W[6] * (3 - rating) * (10 - d) / 9);
  const difficulty = clamp(round((1 - W[7]) * (d + change) + W[7] * initialDifficulty(4)), 1, 10);
  let stability: number;
  if (days <= 0) {
    // 短时再学。答对时不让稳定性下降。
    const factor = Math.pow(s, -W[19]) * Math.exp(W[17] * (rating - 3 + W[18]));
    stability = s * (grade === "again" ? factor : Math.max(1, factor));
  } else {
    const forgotten = 1 - retrievability(memory, days);
    if (grade === "again") {
      const afterLapse = W[11] * Math.pow(d, -W[12]) * (Math.pow(s + 1, W[13]) - 1) * Math.exp(W[14] * forgotten);
      stability = Math.min(afterLapse, s / Math.exp(W[17] * W[18]));
    } else {
      const gain = Math.exp(W[8]) * (11 - d) * Math.pow(s, -W[9]) * (Math.exp(W[10] * forgotten) - 1);
      stability = s * (1 + gain * (grade === "hard" ? W[15] : 1));
    }
  }
  return { difficulty, stability: round(clamp(stability, 0.001, MAX_DAYS)) };
}

function readState(raw: unknown): ReviewState {
  const state = raw as ReviewState;
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (!state || !Number.isFinite(state.stability) || state.stability < 0.001 || state.stability > MAX_DAYS
    || !Number.isFinite(state.difficulty) || state.difficulty < 1 || state.difficulty > 10
    || !count(state.reviewedAt) || state.reviewedAt > 8.64e15 || !count(state.reviews)
    || !count(state.misses) || state.misses > state.reviews) {
    throw new Error("无效的 FSRS 记忆状态");
  }
  const { stability, difficulty, reviewedAt, reviews, misses } = state;
  return { stability, difficulty, reviewedAt, reviews, misses };
}

export function readSchedule(value: unknown): Schedule | undefined {
  if (value == null) return;
  const { current, before } = value as Schedule;
  return { current: readState(current), before: before === null ? null : readState(before) };
}
