import assert from "node:assert/strict";
import { test } from "node:test";
import { localDay, shiftLocalDays } from "../src/calendar.ts";
import { parseTemplates, splitCards, withAnswer } from "../src/cards.ts";
import { gradeNote, locate, plan, position, report, sameCard } from "../src/study.ts";
import { Store } from "../src/store.ts";
import { ReadingSession } from "../src/tracker.ts";

const now = new Date(2026, 11, 20, 10).getTime();
const make = () => new Store(async () => {});
const cards = splitCards("## 第一题\n一\n## 第二题\n二\n## 第二题\n三");

test("卡片定位支持同名标题、插入章节和标题丢失", () => {
  const p = position("a.md", cards, 2);
  assert.equal(p.occurrence, 1);
  assert.equal(locate([cards[0]!, ...cards], p), 3);
  assert.equal(locate(cards.slice(0, 1), p), 0);
  assert.equal(sameCard(p, position("a.md", cards, 1)), false);
});

test("升级旧数据，历史去重、收藏、滚动和模板持久化，目录移动和删除同步", async () => {
  let saved: unknown;
  const s = new Store(async data => { saved = data; });
  s.load({schemaVersion:2, settings:{folders:["A"]},notes:{}});
  const p = position("A/a.md", cards, 1);
  s.templates = "demo | 口试 | 查看 | :::";
  s.visit(position(p.path, cards, 0));
  s.visit(p);
  p.top = 156;
  assert.ok(s.toggleFavorite(p));
  s.move("A", "B");
  await s.flush();
  const next = make();
  next.load(saved);
  assert.equal(next.templates, s.templates);
  assert.equal(next.history.length, 1);
  assert.equal(next.history[0]?.top, 156);
  assert.equal(next.favorites[0]?.path, "B/a.md");
  assert.equal(next.toggleFavorite(next.history[0]!), false);
  next.toggleFavorite(p);
  next.remove("B");
  assert.equal(next.history.length + next.favorites.length, 0);
});

test("最近阅读保留 100 篇，损坏的阅读位置禁止覆盖写入", () => {
  const s = make();
  for (let i = 0; i < 102; i++) s.visit(position(i + ".md", cards, 0));
  assert.equal(s.history.length, 100);
  assert.equal(s.history[0]?.path, "101.md");
  assert.throws(() => s.load({schemaVersion:2, settings:{folders:[]},notes:{},favorites:[{}]}));
  assert.equal(s.readOnly, true);
});

test("连续记住逐步延长，改评和重载不会重复计分，忘后再练保留记忆状态", async () => {
  let saved: unknown;
  const s = new Store(async data => { saved = data; });
  const stats = s.record("a").stats;
  let time = now;
  for (const gap of [2, 11, 46, 163]) {
    gradeNote(stats, "good", time);
    gradeNote(stats, "good", time + 5000);
    assert.equal(stats.nextReviewAt, shiftLocalDays(time, gap));
    time = stats.nextReviewAt!;
  }
  const before = structuredClone(stats.fsrs!.current);
  assert.equal(before.reviews, 4);
  gradeNote(stats, "hard", time);
  assert.ok(stats.nextReviewAt! > shiftLocalDays(time, 1));
  s.changed();
  await s.flush();
  const reopened = make();
  reopened.load(saved);
  const restored = reopened.record("a").stats;
  assert.deepEqual(restored.fsrs, stats.fsrs);
  gradeNote(restored, "again", time);
  assert.equal(restored.nextReviewAt, time + 600000);
  assert.deepEqual(restored.fsrs!.before, before);
  assert.equal(restored.fsrs!.current.reviews, 5);
  assert.equal(restored.fsrs!.current.misses, 1);
  gradeNote(restored, "good", time);
  assert.equal(restored.fsrs!.current.misses, 0);
  assert.equal(restored.fsrs!.current.reviews, 5);
  gradeNote(restored, "again", time);
  assert.equal(restored.fsrs!.current.stability, 4.71604395);
  gradeNote(restored, "good", time + 600000);
  assert.equal(restored.fsrs!.current.reviews, 6);
  assert.equal(restored.nextReviewAt, shiftLocalDays(time + 600000, 5));
});

test("到期队列按时间排序、遵循筛选，忘了十分钟后回队且停留不自动消除", () => {
  const s = make();
  const files = ["a","b","c"].map(path => ({path}));
  for (const [i, f] of files.entries()) gradeNote(s.record(f.path).stats,"again",now - i * 1000);
  assert.equal(plan(files,s.notes,now).done,3);
  const reading = new ReadingSession(s.record("a"), 0, now, () => {});
  for (let i=1;i<=6;i++) reading.tick(i*1000, now+i*1000);
  assert.equal(plan(files,s.notes,now + 599999).due.length,2);
  assert.deepEqual(plan(files.slice(0,2),s.notes,now + 600000).due.map(f=>f.path),["b","a"]);
});

test("热力图按本地日期、篇数去重，掌握度依据自评", () => {
  const s = make();
  const a = s.record("a");
  const b = s.record("b");
  const metrics = {impressions:3, effectiveVisits:2, activeSeconds:60};
  a.daily[localDay(now)] = metrics;
  b.daily[localDay(shiftLocalDays(now,-7))] = metrics;
  for (const i of [-4,-3,0]) gradeNote(a.stats,"good",shiftLocalDays(now,i));
  gradeNote(b.stats,"hard",now);
  const files = [{path:"a"},{path:"b"},{path:"c"}];
  const week = report(files,s.notes,now,7);
  assert.equal(week.days.at(-1)?.reads,1);
  assert.equal(week.distinct,1);
  assert.equal(week.minutes,1);
  assert.deepEqual(week.levels,{未自评:1,需巩固:1,学习中:0,已掌握:1});
  assert.equal(report(files,s.notes,now,30).active,2);
});

test("问答模板匹配自定义分隔行，保留代码块，残缺答案回退", () => {
  const [template] = parseTemplates("#math/quiz | 数学 | 查看 | :::");
  assert.equal(template?.tag,"math/quiz");
  assert.throws(() => parseTemplates("x|x|x|x\nx|y|y|y"));
  assert.throws(() => parseTemplates("x||y"));
  assert.throws(() => parseTemplates("x|y|z|---"));
  const [card] = splitCards("## 测试\n~~~\n:::\n~~~\n题目\n:::\n**答案**");
  const result = withAnswer(card!,template!.marker);
  assert.equal(result.answer,"**答案**");
  assert.ok(result.markdown.includes(":::"));
  assert.equal(withAnswer(card!, "不存在"),card);
});
