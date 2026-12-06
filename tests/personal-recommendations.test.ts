import assert from "node:assert/strict";
import { test } from "node:test";
import { localDay, shiftLocalDays } from "../src/calendar.ts";
import { librarySummary } from "../src/coverage.ts";
import { LinkGraph } from "../src/graph.ts";
import { DEFAULT_WEIGHTS, normalizeWeights, type Weights } from "../src/preferences.ts";
import { recommendMixed } from "../src/recommender.ts";
import { dueWeight } from "../src/review.ts";
import { Store } from "../src/store.ts";
import { ReadingSession } from "../src/tracker.ts";

const now = new Date(2026, 11, 6, 12).getTime();
const day = 86_400_000;
const zero: Weights = { related: 0, review: 0, lowExposure: 0, random: 0 };
const note = (letter: string) => ({ path: letter + ".md" });
const files = [note("A"), note("B"), note("C"), note("D"), note("E"), note("F"), note("G")] as const;
const [a, b, c, d, e, f, g] = files;
const store = () => new Store(async () => {});

function seeded(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
}

function fixture() {
  const graph = new LinkGraph();
  graph.replaceOutgoing(a.path, [b.path]);
  graph.replaceOutgoing(b.path, [c.path]);
  const data = store();
  const stats = (file: typeof a) => data.record(file.path).stats;
  const recommend = (
    weights: Readonly<Weights>,
    random: () => number,
    current: typeof a | undefined = a,
    recent: Array<typeof a> = [a],
    eligible = new Set(files),
  ) => recommendMixed(
    { current, recent, eligible },
    () => graph,
    (path) => [...eligible].find((file) => file.path === path),
    (file) => data.notes.get(file.path)?.stats,
    weights,
    now,
    random,
  );
  return { stats, recommend };
}

test("相对权重按总和归一化，全零表示均匀随机", () => {
  assert.deepEqual(normalizeWeights(DEFAULT_WEIGHTS), { related: 0.4, review: 0.3, lowExposure: 0.2, random: 0.1 });
  assert.deepEqual(normalizeWeights({ ...zero, related: 20, review: 20 }), { ...zero, related: 0.5, review: 0.5 });
  assert.deepEqual(normalizeWeights(zero), { ...zero, random: 1 });
});

test("固定随机种子下四个分支按权重抽取，关联池覆盖一阶和二阶", () => {
  const { stats, recommend } = fixture();
  Object.assign(stats(d), { effectiveVisits: 1, reviewLevel: 1, nextReviewAt: now });
  const draws = seeded(251);
  const counts = { direct: 0, indirect: 0, review: 0, lowExposure: 0, random: 0 };
  for (let i = 0; i < 8000; i++) {
    const result = recommend(DEFAULT_WEIGHTS, draws)!;
    counts[result.reason]++;
    assert.notEqual(result.item, a);
    if (result.reason === "review") assert.equal(result.item, d);
  }
  assert.ok(counts.direct > counts.indirect && counts.indirect > 0);
  for (const [count, expected] of [[counts.direct + counts.indirect, 0.4], [counts.review, 0.3],
    [counts.lowExposure, 0.2], [counts.random, 0.1]] as const) {
    assert.ok(Math.abs(count / 8000 - expected) < 0.025);
  }
});

test("复习分支排除未到期笔记，逾期比例与反馈共同影响抽取", () => {
  const { stats, recommend } = fixture();
  Object.assign(stats(b), { effectiveVisits: 2, reviewLevel: 2, nextReviewAt: now, preference: "important" });
  Object.assign(stats(c), { effectiveVisits: 3, reviewLevel: 2, nextReviewAt: now - 12 * day, preference: "less" });
  Object.assign(stats(d), { effectiveVisits: 5, reviewLevel: 5, nextReviewAt: now + 1 });
  assert.equal(dueWeight(stats(b), now), 1);
  assert.equal(dueWeight(stats(c), now), 5);
  assert.equal(dueWeight(stats(d), now), 0);
  assert.deepEqual(recommend({ ...zero, review: 100 }, () => 0.52), { item: b, reason: "review" });
  assert.deepEqual(recommend({ ...zero, review: 100 }, () => 0.55), { item: c, reason: "review" });
});

test("低曝光先比较有效阅读，再比较曝光，边界同分笔记均可抽到", () => {
  const { stats, recommend } = fixture();
  stats(b).impressions = 1;
  stats(c).impressions = stats(d).impressions = 3;
  stats(e).impressions = 30;
  stats(f).effectiveVisits = stats(g).effectiveVisits = 1;
  const random = seeded(101);
  const selected = new Set(Array.from({ length: 200 }, () =>
    recommend({ ...zero, lowExposure: 100 }, random)?.item,
  ));
  assert.deepEqual(selected, new Set([b, c, d]));
});

test("无记录、分支为空、全零及小资料库均可回退，随机分支忽略反馈", () => {
  const { stats, recommend } = fixture();
  const isolated = new Set([d, e, f]);
  stats(d).preference = "less";
  stats(f).preference = "important";
  assert.deepEqual(recommend(zero, () => 0, undefined, [], isolated), { item: d, reason: "random" });
  assert.deepEqual(recommend({ ...zero, review: 100 }, () => 0.4, undefined, [], isolated),
    { item: e, reason: "random" });
  assert.deepEqual(recommend(DEFAULT_WEIGHTS, () => 0, a, [a, d, e], new Set([a, d, e])),
    { item: e, reason: "random" });
  assert.deepEqual(recommend(DEFAULT_WEIGHTS, () => 0, a, [a], new Set([a])), { item: a, reason: "random" });
  assert.equal(recommend(DEFAULT_WEIGHTS, () => 0, a, [a], new Set()), undefined);
});

function finishReading(record: ReturnType<Store["record"]>, readAt: number): void {
  const reading = new ReadingSession(record, 0, readAt - 5000, () => {});
  for (let i = 1; i <= 5; i++) reading.tick(i * 1000, readAt - 5000 + i * 1000);
}

test("轻量间隔按本地自然日推进，快速跳过和同日重读不提前复习", () => {
  const note = store().record(a.path);
  const skip = new ReadingSession(note, 0, now, () => {});
  skip.pause(700, now + 700);
  assert.equal(note.stats.nextReviewAt, null);
  for (const [offset, interval] of [1, 3, 7, 14, 30, 30].entries()) {
    const readAt = shiftLocalDays(now, offset);
    finishReading(note, readAt);
    const next = shiftLocalDays(readAt, interval);
    assert.equal(note.stats.nextReviewAt, next);
    finishReading(note, readAt + 60000);
    assert.equal(note.stats.nextReviewAt, next);
    assert.equal(note.stats.lastReviewDay, localDay(readAt));
  }
  assert.equal(note.stats.reviewLevel, 5);
  assert.equal(note.stats.effectiveVisits, 12);
  assert.equal(note.stats.impressions, 13);
});

test("覆盖率只算当前资料库的有效阅读，日期边界和每周去重正确", () => {
  const data = store();
  for (const offset of [0, -1, -6, -7]) finishReading(data.record(a.path), shiftLocalDays(now, offset));
  finishReading(data.record(b.path), shiftLocalDays(now, -29));
  new ReadingSession(data.record(c.path), 0, now, () => {});
  finishReading(data.record(d.path), shiftLocalDays(now, -30));
  finishReading(data.record(d.path), shiftLocalDays(now, 1));
  finishReading(data.record("库外.md"), now);
  const result = librarySummary([a, b, c, d], data.notes, now);
  assert.equal(result.read, 3);
  assert.equal(result.unread, 1);
  assert.equal(result.coverage7, 1);
  assert.equal(result.coverage30, 2);
  assert.deepEqual(result.weeks.map((week) => week.distinct), [1, 1, 0, 0]);
  assert.equal(result.weeks[0]?.start, "2026-11-30");
  assert.equal(librarySummary([], data.notes, now).coverage30, 0);
});

test("旧版记录按已知有效阅读日迁移，权重、反馈和复习进度能再载入", async () => {
  let snapshot: unknown;
  const data = new Store(async (value) => { snapshot = value; });
  const today = Date.now();
  const yesterday = shiftLocalDays(today, -1);
  const counts = { impressions: 8, effectiveVisits: 4, activeSeconds: 23 };
  data.load({
    schemaVersion: 1,
    settings: { folders: ["资料"], mode: "related" },
    notes: { [a.path]: { ...counts, lastShownAt: today, lastReadAt: today } },
    daily: { [a.path]: { [localDay(yesterday)]: counts, [localDay(today)]: counts } },
  });
  const before = data.notes.get(a.path)!.stats;
  assert.equal(data.mode, "related");
  assert.equal(before.effectiveVisits, 4);
  assert.equal(before.reviewLevel, 2);
  assert.equal(before.nextReviewAt, shiftLocalDays(today, 3));
  data.setMode("mixed");
  data.setWeights({ related: -5, review: 35, lowExposure: 0, random: 150 });
  data.setPreference(a.path, "important");
  data.move(a.path, b.path);
  await data.flush();

  const restarted = store();
  restarted.load(snapshot);
  assert.equal(restarted.mode, "mixed");
  assert.deepEqual(restarted.weights, { related: 0, review: 35, lowExposure: 0, random: 100 });
  assert.deepEqual(restarted.notes.get(b.path)?.stats, before);
  assert.equal(restarted.notes.get(b.path)?.stats.preference, "important");
});
