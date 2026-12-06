import assert from "node:assert/strict";
import { test } from "node:test";
import { localDay } from "../src/calendar.ts";
import { Store } from "../src/store.ts";
import { ReadingSession } from "../src/tracker.ts";

const now = Date.now();

test("快划算曝光和实际停留，满五秒每次展示只算一次", () => {
  const store = new Store(async () => {});
  const note = store.record("知识/A.md");
  const quick = new ReadingSession(note, 0, now, () => store.changed());
  quick.pause(400, now + 400);
  const full = new ReadingSession(note, 1000, now + 1000, () => store.changed());
  for (let i = 2; i <= 8; i++) full.tick(i * 1000, now + i * 1000);
  assert.equal(note.stats.impressions, 2);
  assert.equal(note.stats.effectiveVisits, 1);
  assert.equal(note.stats.activeSeconds, 7.4);
  assert.equal(note.stats.lastReadAt, now + 6000);
});

test("后台不补记，空闲停止后可恢复，设备休眠的增量受限", () => {
  const store = new Store(async () => {});
  const note = store.record("A.md");
  const session = new ReadingSession(note, 0, now, () => {});
  session.pause(500, now + 500);
  session.tick(45_000, now + 45_000);
  session.resume(45_000);
  for (let i = 46; i <= 136; i++) session.tick(i * 1000, now + i * 1000);
  assert.equal(note.stats.activeSeconds, 90.5);
  session.activity(136_500, now + 136_500);
  session.tick(300_000, now + 300_000);
  assert.equal(note.stats.activeSeconds, 92);
  assert.equal(note.stats.effectiveVisits, 1);
});

test("跨午夜的活跃时间和有效阅读分别归入本地日期", () => {
  const midnight = new Date(2026, 5, 6).getTime();
  const note = new Store(async () => {}).record("A.md");
  const session = new ReadingSession(note, 0, midnight - 4500, () => {});
  for (let i = 1; i <= 5; i++) session.tick(i * 1000, midnight - 4500 + i * 1000);
  assert.deepEqual(note.daily[localDay(midnight - 1)], { impressions: 1, effectiveVisits: 0, activeSeconds: 4.5 });
  assert.deepEqual(note.daily[localDay(midnight)], { impressions: 0, effectiveVisits: 1, activeSeconds: 0.5 });
});

test("重启后恢复统计和配置，移动继承，删除后同路径的新笔记独立计数", async () => {
  let data: unknown;
  const store = new Store(async (snapshot) => { data = snapshot; });
  store.setFolders(["知识", "知识/子"]);
  const note = store.record("知识/子/A.md");
  new ReadingSession(note, 0, now, () => store.changed());
  store.move("知识", "归档");
  assert.equal(store.notes.get("归档/子/A.md"), note);
  assert.deepEqual(store.folders, ["归档", "归档/子"]);
  store.remove("归档/子/A.md");
  const replacement = store.record("归档/子/A.md");
  new ReadingSession(replacement, 0, now, () => store.changed());
  await store.flush();

  const restarted = new Store(async () => {});
  restarted.load(data);
  assert.deepEqual(restarted.folders, ["归档", "归档/子"]);
  assert.equal(restarted.notes.get("归档/子/A.md")?.stats.impressions, 1);
  assert.equal(restarted.archived[0]?.record.stats.impressions, 1);
  assert.equal(restarted.archived[0]?.record.daily[localDay(now)]?.impressions, 1);
});

test("写入串行，写入期间变更也会保存", async () => {
  const snapshots: unknown[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const store = new Store(async (snapshot) => {
    snapshots.push(snapshot);
    if (snapshots.length === 1) await blocked;
  });
  store.setFolders(["A"]);
  const first = store.flush();
  store.setFolders(["B"]);
  const second = store.flush();
  assert.equal(snapshots.length, 1);
  release();
  await Promise.all([first, second]);
  assert.equal(snapshots.length, 2);
  const restarted = new Store(async () => {});
  restarted.load(snapshots[1]);
  assert.deepEqual(restarted.folders, ["B"]);
});

test("损坏或版本不兼容时保留原数据", async () => {
  let writes = 0;
  const store = new Store(async () => { writes++; });
  assert.throws(() => store.load({ schemaVersion: 2 }));
  store.setFolders(["A"]);
  await store.flush();
  assert.equal(writes, 0);
});

test("v0.1 数据继续使用随机模式，v0.2 保存并恢复阅读模式", async () => {
  let snapshot: unknown;
  const store = new Store(async (data) => { snapshot = data; });
  store.load({ schemaVersion: 1, settings: { folders: ["A"] }, notes: {} });
  assert.equal(store.mode, "random");
  store.setMode("related");
  await store.flush();

  const restarted = new Store(async () => {});
  restarted.load(snapshot);
  assert.equal(restarted.mode, "related");
  assert.deepEqual(restarted.folders, ["A"]);
  assert.equal(restarted.splitCards, true);
});

test("旧版数据默认开启按卡片阅读，关闭后可持久化恢复", async () => {
  let snapshot: unknown;
  const store = new Store(async (data) => { snapshot = data; });
  store.load({ schemaVersion: 2, settings: { folders: ["A"], mode: "mixed" }, notes: {} });
  assert.equal(store.splitCards, true);

  store.setSplitCards(false);
  await store.flush();

  const restarted = new Store(async () => {});
  restarted.load(snapshot);
  assert.equal(restarted.splitCards, false);
});
