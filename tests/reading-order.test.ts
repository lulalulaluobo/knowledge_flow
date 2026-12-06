import assert from "node:assert/strict";
import { test } from "node:test";
import { inLibrary, ReadingOrder, swipeDirection } from "../src/reading-order.ts";

test("资料库递归匹配完整文件夹路径", () => {
  assert.equal(inLibrary("知识/子目录/一.md", ["知识", "知识/子目录", "归档"]), true);
  assert.equal(inLibrary("归档/二.md", ["知识", "归档"]), true);
  assert.equal(inLibrary("知识备份/三.md", ["知识", "归档"]), false);
  assert.equal(inLibrary("根.md", [""]), true);
  assert.equal(inLibrary("根.md", []), false);
});

test("连续 30 篇随机不放回，第二轮避免立即重复", () => {
  const files = new Set(Array.from({ length: 30 }, (_, index) => index));
  const order = new ReadingOrder<number>(() => 0);
  const first = Array.from({ length: 30 }, () => order.move(1, files));
  assert.equal(new Set(first).size, 30);
  const second = Array.from({ length: 30 }, () => order.move(1, files));
  assert.notEqual(first[29], second[0]);
  assert.equal(new Set(second).size, 30);
});

test("回退和前进沿既有历史，跳过已经删除的笔记", () => {
  const order = new ReadingOrder<string>(() => 0);
  const files = new Set(["A", "B", "C"]);
  assert.equal(order.move(1, files), "A");
  assert.equal(order.move(1, files), "B");
  assert.equal(order.move(1, files), "C");
  assert.equal(order.move(-1, files), "B");
  files.delete("B");
  assert.equal(order.move(-1, files), "A");
  assert.equal(order.move(1, files), "C");
  assert.equal(order.move(1, files), "A");
});

test("单篇可重复，空库不返回项目", () => {
  const order = new ReadingOrder<string>(() => 0);
  const files = new Set(["A"]);
  assert.equal(order.move(1, files), "A");
  assert.equal(order.move(1, files), "A");
  assert.equal(order.move(1, new Set()), undefined);
});

test("只接受从正文边界开始的明确纵向手势", () => {
  assert.equal(swipeDirection(0, -70, false, false), null);
  assert.equal(swipeDirection(0, -70, false, true), 1);
  assert.equal(swipeDirection(0, 70, true, false), -1);
  assert.equal(swipeDirection(100, 80, true, true), null);
  assert.equal(swipeDirection(0, 30, true, true), null);
});

test("peek 预先确定下一篇，move(1) 沿用同一结果，取消队列不污染未读池", () => {
  const files = new Set(["A", "B", "C"]);
  const order = new ReadingOrder<string>(() => 0);
  assert.equal(order.move(1, files), "A");

  const peeked = order.peek(files);
  assert.equal(peeked?.item, "B");
  assert.equal(order.peek(files)?.item, "B");
  // 清除队列后再次抽取，B 不应被提前消耗掉。
  order.clearQueue();
  assert.equal(order.move(1, files), "B");

  const next = order.peek(files);
  assert.equal(next?.item, "C");
  assert.equal(order.move(1, files), "C");
  // 回退后再前进，peek 直接命中既有历史。
  assert.equal(order.move(-1, files), "B");
  assert.equal(order.peek(files)?.item, "C");
});
