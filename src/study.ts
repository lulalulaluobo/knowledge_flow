import { localDay, shiftLocalDays } from "./calendar.ts";
import type { Card } from "./cards.ts";
import type { NoteRecord, NoteStats } from "./store.ts";
import { DEFAULT_RETENTION, fsrsInterval, nextMemory, type ReviewState } from "./fsrs.ts";
import { reviewInterval } from "./review.ts";

export const grades = { again: "忘了", hard: "模糊", good: "记住了" } as const;
export type Grade = keyof typeof grades;

export interface Position {
  path: string;
  index: number;
  title: string;
  occurrence: number;
  top: number;
  time: number;
}

export function positions(data: unknown): Position[] {
  if (data == null) return [];
  if (!Array.isArray(data) || !data.every(p => p && typeof p.path === "string" &&
    typeof p.title === "string" && Number.isInteger(p.index) && p.index >= 0 &&
    Number.isInteger(p.occurrence) && p.occurrence >= 0 && Number.isFinite(p.top) && Number.isFinite(p.time))) {
    throw new Error("无效的阅读位置");
  }
  return data;
}

function heading(card: Card): string {
  return card.section || card.markdown.trimStart().slice(0, 64).split("\n", 1)[0] || "正文";
}

const anchors = new WeakMap<readonly Card[], { title: string; occurrence: number }[]>();

export function position(path: string, cards: readonly Card[], index: number): Position {
  let entries = anchors.get(cards);
  if (!entries) {
    const counts = new Map<string, number>();
    entries = cards.map(card => {
      const title = heading(card);
      const occurrence = counts.get(title) ?? 0;
      counts.set(title, occurrence + 1);
      return { title, occurrence };
    });
    anchors.set(cards, entries);
  }
  return { path, index, ...entries[index]!, top: 0, time: Date.now() };
}

export function sameCard(a: Position, b: Position): boolean {
  return a.path === b.path && a.title === b.title && a.occurrence === b.occurrence;
}

export function locate(cards: readonly Card[], p: Position): number {
  let occurrence = 0;
  const found = cards.findIndex(card => heading(card) === p.title && occurrence++ === p.occurrence);
  return found < 0 ? Math.min(p.index, cards.length - 1) : found;
}

const RETRY_MS = 10 * 60_000;
const DAY = 86_400_000;

// 用本地时钟计算完整天数，夏令时切换不会把次日同一时刻当成短时再学。
function elapsedDays(start: number, end: number): number {
  const clock = (time: number) => time - new Date(time).getTimezoneOffset() * 60_000;
  return Math.max(0, Math.floor((clock(end) - clock(start)) / DAY));
}

// 旧数据只记录了最近一次自评。用旧间隔估算稳定性，不虚构评分次数。
function legacyMemory(stats: NoteStats): ReviewState | null {
  if (!stats.grade || stats.nextReviewAt == null) return null;
  const memory = nextMemory(null, stats.grade, 0);
  const gap = reviewInterval(stats.reviewLevel);
  const reviewedAt = stats.grade === "again" ? stats.nextReviewAt - RETRY_MS
    : shiftLocalDays(stats.nextReviewAt, stats.grade === "hard" ? -1 : -gap);
  return {
    ...memory, stability: stats.grade === "again" ? memory.stability : gap,
    reviewedAt: Math.max(0, reviewedAt), reviews: 0, misses: 0,
  };
}

// 预览与保存共用计算路径。未到期时当天改评，替换本轮结果；十分钟后再练则新开一轮。
export function previewGrade(stats: NoteStats | undefined, grade: Grade, now: number, target = DEFAULT_RETENTION) {
  const previous = stats?.fsrs;
  const due = stats?.nextReviewAt;
  const correcting = due != null && now < due && (stats?.gradeDay === localDay(now) || stats?.grade === "again");
  if (correcting && previous && grade === stats.grade) return { fsrs: previous, due };
  let before = previous?.current ?? null;
  if (correcting && previous) {
    before = previous.before;
  } else if (!previous && stats?.grade) {
    if (!correcting) before = legacyMemory(stats);
    else if (stats.baseLevel) {
      // 升级当天改评只能恢复旧版保留的评级前等级。
      before = legacyMemory({ ...stats, grade: "good", reviewLevel: stats.baseLevel, nextReviewAt: now });
    }
  }
  const memory = nextMemory(before, grade, before ? elapsedDays(before.reviewedAt, now) : 0);
  const current: ReviewState = {
    ...memory, reviewedAt: now, reviews: (before?.reviews ?? 0) + 1,
    misses: (before?.misses ?? 0) + Number(grade === "again"),
  };
  return {
    fsrs: { before, current },
    due: grade === "again" ? now + RETRY_MS : shiftLocalDays(now, fsrsInterval(memory, target)),
  };
}

export function gradeNote(stats: NoteStats, grade: Grade, now: number, target = DEFAULT_RETENTION): void {
  const { fsrs, due } = previewGrade(stats, grade, now, target);
  stats.fsrs = fsrs;
  stats.gradeDay = stats.lastReviewDay = localDay(now);
  stats.grade = grade;
  stats.nextReviewAt = due;
  delete stats.baseLevel;
}

export function intervalLabel(due: number, now: number): string {
  const minutes = Math.max(1, Math.ceil((due - now) / 60_000));
  if (minutes < 60) return minutes + " 分钟";
  if (minutes < 23 * 60) return Math.ceil(minutes / 60) + " 小时";
  return Math.max(1, Math.round(minutes / 1440)) + " 天";
}

export function plan<T extends {path: string}>(files: Iterable<T>, notes: Map<string, NoteRecord>, now: number) {
  const due: T[] = [];
  let done = 0;
  let upcoming: number | undefined;
  const today = localDay(now);
  for (const file of files) {
    const stats = notes.get(file.path)?.stats;
    if (!stats) continue;
    if (stats.nextReviewAt != null && stats.nextReviewAt <= now) due.push(file);
    else {
      if (stats.gradeDay === today) done++;
      if (stats.nextReviewAt != null && (upcoming == null || stats.nextReviewAt < upcoming)) upcoming = stats.nextReviewAt;
    }
  }
  due.sort((a, b) => notes.get(a.path)!.stats.nextReviewAt! - notes.get(b.path)!.stats.nextReviewAt!);
  return { due, done, upcoming };
}

export function report(files: Iterable<{path: string}>, notes: Map<string, NoteRecord>, now: number, count: number) {
  const days = Array.from({ length: count }, (_, i) => ({
    date: localDay(shiftLocalDays(now, i + 1 - count)), reads: 0, seconds: 0,
  }));
  const map = new Map(days.map(d => [d.date, d]));
  const levels = { 未自评: 0, 需巩固: 0, 学习中: 0, 已掌握: 0 };
  let distinct = 0;
  for (const {path} of files) {
    const record = notes.get(path);
    const stats = record?.stats;
    if (!stats?.grade) levels.未自评++;
    else if (stats.grade !== "good") levels.需巩固++;
    else if (stats.fsrs ? stats.fsrs.current.stability >= 7 : stats.reviewLevel >= 3) levels.已掌握++;
    else levels.学习中++;
    if (!record) continue;
    let read = false;
    for (const [date, metrics] of Object.entries(record.daily)) {
      const day = map.get(date);
      if (!day) continue;
      day.seconds += metrics.activeSeconds;
      if (metrics.effectiveVisits) {
        day.reads++;
        read = true;
      }
    }
    if (read) distinct++;
  }
  return { days, levels, distinct, active: days.filter(day => day.reads).length,
    minutes: Math.round(days.reduce((sum, day) => sum + day.seconds, 0) / 60) };
}
