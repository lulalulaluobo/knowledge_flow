import { localDay, shiftLocalDays } from "./calendar.ts";
import type { NoteStats } from "./store.ts";

// 仅用于尚未进行 FSRS 自评的旧记录和旧版数据迁移。
const INTERVAL_DAYS = [1, 3, 7, 14, 30] as const;
const DAY_MS = 86_400_000;

export function reviewInterval(level: number): number {
  return INTERVAL_DAYS[Math.max(0, Math.min(INTERVAL_DAYS.length, level) - 1)]!;
}

export function advanceReview(stats: NoteStats, readAt: number): void {
  const day = localDay(readAt);
  if (stats.lastReviewDay && day <= stats.lastReviewDay) return;
  stats.reviewLevel = Math.min(stats.reviewLevel + 1, INTERVAL_DAYS.length);
  stats.lastReviewDay = day;
  stats.nextReviewAt = shiftLocalDays(readAt, reviewInterval(stats.reviewLevel));
}

export function migrateReview(stats: NoteStats, readDays: Iterable<string>): void {
  const days = new Set(readDays);
  if (stats.lastReadAt !== null) days.add(localDay(stats.lastReadAt));
  const last = [...days].sort().pop();
  if (!last) return;
  const readAt = stats.lastReadAt !== null && localDay(stats.lastReadAt) === last
    ? stats.lastReadAt
    : new Date(last + "T00:00:00").getTime();
  if (!Number.isFinite(readAt)) return;
  stats.reviewLevel = Math.min(days.size - 1, INTERVAL_DAYS.length - 1);
  advanceReview(stats, readAt);
}

export function dueWeight(stats: NoteStats | undefined, now: number): number {
  const due = stats?.nextReviewAt;
  if ((!stats?.effectiveVisits && !stats?.grade) || due == null || due > now) return 0;
  // 间隔越短，同样的延迟越值得优先复习。十分钟再学以一天为下限，避免挤占整批推荐。
  const interval = stats.fsrs ? Math.max(DAY_MS, due - stats.fsrs.current.reviewedAt)
    : reviewInterval(stats.reviewLevel) * DAY_MS;
  return 1 + (now - due) / interval;
}
