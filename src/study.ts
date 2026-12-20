import { localDay, shiftLocalDays } from "./calendar.ts";
import type { Card } from "./cards.ts";
import type { NoteRecord, NoteStats } from "./store.ts";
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

export function gradeNote(stats: NoteStats, grade: Grade, now: number): void {
  const day = localDay(now);
  // 当天反复点击不会累加等级。允许修改当天的自评。
  if (stats.gradeDay !== day || (stats.grade === "again" && (stats.nextReviewAt ?? 0) <= now)) {
    stats.baseLevel = stats.grade ? stats.reviewLevel : 0;
  }
  const base = stats.baseLevel ?? 0;
  stats.reviewLevel = grade === "again" ? 0 : grade === "hard" ? Math.max(0, base - 1) : Math.min(5, base + 1);
  stats.gradeDay = stats.lastReviewDay = day;
  stats.grade = grade;
  stats.nextReviewAt = grade === "again" ? now + 600000 :
    shiftLocalDays(now, grade === "hard" ? 1 : reviewInterval(stats.reviewLevel));
}

export function plan<T extends {path: string}>(files: Iterable<T>, notes: Map<string, NoteRecord>, now: number) {
  const due: T[] = [];
  let done = 0;
  const today = localDay(now);
  for (const file of files) {
    const stats = notes.get(file.path)?.stats;
    if (!stats) continue;
    if (stats.nextReviewAt != null && stats.nextReviewAt <= now) due.push(file);
    else if (stats.gradeDay === today) done++;
  }
  due.sort((a, b) => notes.get(a.path)!.stats.nextReviewAt! - notes.get(b.path)!.stats.nextReviewAt!);
  return { due, done };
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
    else if (stats.reviewLevel >= 3) levels.已掌握++;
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
