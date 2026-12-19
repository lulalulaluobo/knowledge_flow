import assert from "node:assert/strict";
import { test } from "node:test";
import { groupOf, studyTitle, topicLibrary, topicRoot } from "../src/topics.ts";
import { ReadingOrder } from "../src/reading-order.ts";

test("主题范围不扩大资料库，区分主卡、工具、英语和导航", () => {
  const library = new Set(["主题复习/02 质量/体系主卡/a.md","主题复习/02 质量/工具卡/b.md",
    "主题复习/04 效率/工具卡/c.md","英语知识卡片/e.md","总览.md"].map(path => ({path:"知识/"+path})));
  assert.equal(topicLibrary(library, "", ""), library);
  assert.equal(topicLibrary(library, "*", "").size, 3);
  assert.equal(topicLibrary(library, "*", "工具卡").size, 2);
  assert.equal(topicLibrary(library, "02 质量", "").size, 2);
  assert.equal(topicLibrary(library, "02 质量", "体系主卡").size, 1);
  assert.equal(topicLibrary(library, "英语", "").size, 1);
  assert.equal(topicLibrary(library, "01 安全", "").size, 0);
  assert.equal(groupOf("主题复习/01 安全/其他/一.md"), undefined);
  assert.equal(studyTitle("复习工具 OEE拆成三层损失"), "OEE 拆成三层损失");
});

test("只允许显式扩展同一主题目录，已经覆盖时不重复添加", () => {
  assert.equal(topicRoot(["知识/主题复习/05 交付/工具卡"]), "知识/主题复习");
  assert.equal(topicRoot(["知识/主题复习/05 交付", "知识"]), undefined);
  assert.equal(topicRoot(["甲/主题复习/质量", "乙/主题复习/成本"]), undefined);
  assert.equal(topicRoot(["知识/主题复习/05 交付", "知识/主题复习"]), undefined);
});

test("选篇后可退回，预取不会越过新范围", () => {
  const order = new ReadingOrder<string>(() => 0);
  order.select("A");
  order.peek(new Set(["A","B"]));
  order.select("C");
  assert.equal(order.move(-1,new Set(["A","C"])), "A");
  order.select("D");
  assert.equal(order.move(1,new Set(["D","E"])), "E");
});
