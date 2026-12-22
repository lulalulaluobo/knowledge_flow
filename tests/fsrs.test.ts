import assert from "node:assert/strict";
import { test } from "node:test";
import { localDay, shiftLocalDays } from "../src/calendar.ts";
import { fsrsInterval, nextMemory, retrievability, type Memory } from "../src/fsrs.ts";
import { dueWeight } from "../src/review.ts";
import { Store } from "../src/store.ts";
import { gradeNote, intervalLabel, plan, previewGrade, type Grade } from "../src/study.ts";

const now = new Date(2026, 0, 4, 11).getTime();
const empty = () => new Store(async () => {});

test("FSRS-6 默认权重与 ts-fsrs 6.0.1 的短期、逾期、遗忘和再学计算一致", () => {
  const cases: [Grade, number, number, number][] = [
    ["again", 0, 6.4133, 0.212],
    ["good", 0, 6.40211507, 0.24668919],
    ["hard", 1, 7.59678469, 1.31404672],
    ["good", 10, 7.58441627, 8.26683402],
    ["again", 35, 9.19124242, 1.50599607],
    ["hard", 0, 9.4483374, 1.50599607],
    ["good", 1, 9.43411743, 2.37190232],
  ];
  let state: Memory | null = null;
  for (const [grade, days, difficulty, stability] of cases) {
    state = nextMemory(state, grade, days);
    assert.deepEqual(state, { difficulty, stability });
    assert.equal(retrievability(state, 0), 1);
    assert.equal(retrievability(state, stability), 0.9);
    assert.ok(retrievability(state, stability * 2) < 0.9);
  }
});

test("三种评分预览不修改记录，实际保存与预览一致", () => {
  for (const [grade, label] of [["again", "10 分钟"], ["hard", "1 天"], ["good", "2 天"]] as const) {
    const stats = empty().record("n").stats;
    const original = structuredClone(stats);
    const preview = previewGrade(stats, grade, now);
    assert.equal(intervalLabel(preview.due, now), label);
    assert.deepEqual(stats, original);
    assert.deepEqual(previewGrade(undefined, grade, now), preview);
    gradeNote(stats, grade, now);
    assert.deepEqual(stats.fsrs, preview.fsrs);
    assert.equal(stats.nextReviewAt, preview.due);
  }
});

test("首次阅读到期未自评时按新卡开始，预览随已用时间和保留率变化", () => {
  const stats = empty().record("n").stats;
  Object.assign(stats, { effectiveVisits: 4, reviewLevel: 5, nextReviewAt: now });
  gradeNote(stats, "good", now);
  assert.equal(stats.fsrs!.current.stability, 2.3065);
  const date = shiftLocalDays(now, 3);
  const good = previewGrade(stats, "good", date);
  const hard = previewGrade(stats, "hard", date);
  assert.ok(good.due > hard.due);
  assert.ok(hard.fsrs.current.difficulty > good.fsrs.current.difficulty);
  assert.ok(previewGrade(stats, "good", date, 95).due < good.due);
  assert.ok(previewGrade(stats, "good", date, 80).due > good.due);
  assert.ok(previewGrade(stats, "good", shiftLocalDays(date, 15)).fsrs.current.stability > good.fsrs.current.stability);
  assert.equal(stats.nextReviewAt, shiftLocalDays(now, 2));
  assert.equal(fsrsInterval({ difficulty: 4, stability: 36500 }, 80), 36500);
  assert.equal(fsrsInterval({ difficulty: 7, stability: 0.001 }, 97), 1);
});

test("v2 原到期、收藏、历史不变，升级后从已有评级估算，不编造复习次数", async () => {
  let data: any;
  const store = new Store(async value => { data = value; });
  const p = { path: "n", index: 0, title: "主动回忆", occurrence: 0, time: now, top: 0 };
  const previous = shiftLocalDays(now, -14);
  const legacy = { ...empty().record("n").stats, grade: "good", gradeDay: localDay(previous),
    lastReviewDay: localDay(previous), reviewLevel: 4, baseLevel: 3, nextReviewAt: now };
  store.load({ schemaVersion: 2, settings: { folders: [] }, history: [p], favorites: [p], notes: { n: legacy } });
  const stats = store.record("n").stats;
  assert.deepEqual(stats, legacy);
  assert.equal(store.retention, 90);
  gradeNote(stats, "good", now);
  assert.equal(stats.fsrs!.before!.stability, 14);
  assert.equal(stats.fsrs!.before!.reviewedAt, previous);
  assert.equal(stats.fsrs!.current.reviews, 1);
  assert.ok(stats.nextReviewAt! > shiftLocalDays(now, 14));
  store.retention = 95;
  store.changed();
  await store.flush();
  assert.equal(data.schemaVersion, 3);
  const reopened = empty();
  reopened.load(data);
  assert.deepEqual(reopened.record("n").stats, stats);
  assert.equal(reopened.retention, 95);
  assert.deepEqual(reopened.favorites, [p]);
  assert.deepEqual(reopened.history, [p]);
});

test("逾期权重使用实际间隔，十分钟后即使跨午夜也能再次评分", () => {
  const s = empty();
  const stats = s.record("n").stats;
  gradeNote(stats, "good", now);
  assert.equal(dueWeight(stats, shiftLocalDays(now, 4)), 2);
  const night = new Date(2026, 0, 10, 23, 55).getTime();
  gradeNote(stats, "again", night);
  const files = [{ path: "n" }];
  assert.equal(plan(files, s.notes, night).upcoming, night + 600000);
  gradeNote(stats, "again", night + 360000);
  assert.equal(stats.nextReviewAt, night + 600000);
  assert.equal(stats.fsrs!.current.reviews, 2);
  assert.deepEqual(plan(files, s.notes, night + 600000).due, files);
  gradeNote(stats, "good", night + 600000);
  assert.equal(stats.fsrs!.current.reviews, 3);
  assert.equal(stats.fsrs!.current.misses, 1);
});

test("损坏的 FSRS 状态触发只读保护，无效的保留率回退至默认值", async () => {
  let writes = 0;
  const store = new Store(async () => { writes++; });
  const data = { schemaVersion: 3, settings: { folders: [], retention: 105 }, notes: {} };
  store.load(data);
  assert.equal(store.retention, 90);
  const stats = empty().record("n").stats;
  gradeNote(stats, "good", now);
  stats.fsrs!.current.stability = 0;
  assert.throws(() => store.load({ ...data, notes: { n: stats } }), /FSRS/);
  store.changed();
  await store.flush();
  assert.equal(writes, 0);
});
