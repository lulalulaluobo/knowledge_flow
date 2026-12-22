import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { splitCards } from "../src/cards.ts";
import { englishPages, recallPreview, startsWithRecall } from "../src/english.ts";

const seven = readFileSync(new URL("../templates/英语知识卡片模板.md", import.meta.url), "utf8");
const template = seven.replace(/> \[!question\] 主动回忆[\s\S]+?(?=> \[!abstract\])/, "");
const parse = (input: string) => englishPages(splitCards(input, "You're not + doing"));

test("旧英语模板按六页显示，保留原句、译文、缩进例子、题目和双链", () => {
  const pages = parse(template.replaceAll("\n", "\r\n"));
  assert.ok(pages);
  assert.deepEqual(pages.map(p => p.kind), ["core", "structure", "compare", "examples", "quiz", "answers"]);
  assert.equal(pages[0]!.rows[1]!.text, "*An example with ==the target phrase==.*");
  assert.equal(pages[0]!.rows[1]!.translation, "自然的中文译文。");
  assert.match(pages[1]!.rows[2]!.details!, /典型用法/);
  assert.equal(pages[2]!.rows[1]!.gloss, "关键差别");
  assert.equal(pages[3]!.rows.length, 3);
  assert.equal(pages[4]!.rows.length, 2);
  assert.equal(pages[5]!.rows[0]!.translation, "语气或重音提示");
  assert.match(pages[5]!.rows[3]!.text, /\[\[已存在的相关笔记\]\]/);
});

test("旧卡保留场景括号、英文嵌套加粗、译文中的英文和选择题子项", () => {
  const old = template.replace("- **具体场景一**：*An example with ==the target phrase==.*（自然中文译文）",
    "- **换衣（动作）**：*I **put on** my jacket.* / *I wore it.*（穿上，留意 *put on*。）")
    .replace("给一个中文场景，让自己脱口说英文。", "选哪个？\n>    - A. test\n>    - B. example")
    .replace("- **常用结构**：`表达 + 成分`", "- **常用结构**：");
  const pages = parse(old)!;
  assert.deepEqual(pages[3]!.rows[0], {
    label: "换衣（动作）", text: "*I **put on** my jacket.* / *I wore it.*", translation: "穿上，留意 *put on*。",
  });
  assert.match(pages[4]!.rows[0]!.details!, /B\. example/);
});

test("缺译文、额外正文、错误顺序和通用卡均回退到原渲染器", () => {
  for (const invalid of [
    template.replace("（自然中文译文）", ""),
    template.replace("## 2", "补充正文\n\n## 2"),
    template.replace("## 3", "## 4"),
    template.replace("> [!abstract]", "![[cover.png]]\n\n> [!abstract]"),
    readFileSync(new URL("../templates/知识卡片模板.md", import.meta.url), "utf8"),
  ]) assert.equal(parse(invalid), undefined);
});

test("主动回忆独立成页，按场景序号核对原例句，兼容换行符", () => {
  const pages = parse(seven.replaceAll("\n", "\r\n"))!;
  assert.deepEqual(pages.map(p => p.kind), ["recall", "core", "structure", "compare", "examples", "quiz", "answers"]);
  const recall = pages[0]!.recall!;
  assert.equal(recall, pages[1]!.recall);
  assert.equal(recall.prompts.length, 2);
  assert.equal(recall.prompts[0]!.answer, "An example with the target phrase.");
  assert.equal(recall.prompts[1]!.answer, "Another example with the target phrase.");
  assert.notEqual(recall, parse(seven)![0]!.recall);
});

test("接话和非高亮例句仅作为核对页的英文答案", () => {
  const example = seven.replace("场景 1", "场景 3")
    .replace("A variation of ==the target phrase==.", "A: Who came? B: ==My friend== came.")
    .replace("Another example with ==the target phrase==.", "Everyone was fawning over her.");
  const [reply, unmarked] = parse(example)![0]!.recall!.prompts;
  assert.equal(reply!.answer, "My friend came.");
  assert.equal(unmarked!.answer, "Everyone was fawning over her.");
  for (const prompt of [reply!, unmarked!]) {
    assert.doesNotMatch(prompt.scene + prompt.goal, /[a-z]/i);
  }
});

test("七页卡不依赖标签缓存，正文格式损坏时仍能独立读取中文场景", () => {
  const cards = splitCards(seven.replace("## 3 场景例句", "## 3 其他"), "make a pit stop");
  assert.equal(englishPages(cards), undefined);
  assert.ok(startsWithRecall(cards));
  assert.ok(!startsWithRecall(splitCards(template)));
  assert.ok(!startsWithRecall(splitCards("> [!question] 主动回忆\n> 普通问题\n\n## 解析\n\n答案")));
  const preview = recallPreview(cards[0]!);
  assert.equal(preview.kind, "recall");
  assert.equal(preview.recall?.prompts.length, 2);
  assert.equal(preview.recall?.prompts[0]?.answer, "");
  assert.doesNotMatch(JSON.stringify(preview.recall!.prompts.map(p => [p.scene, p.goal])), /[a-z]/i);
});

test("提示误填英文时只展示可用的中文场景，全部不可用时保留回忆页", () => {
  const mixed = seven.replace("用中文交代", "make a pit stop");
  const page = parse(mixed)![0]!;
  assert.equal(page.recall!.prompts.length, 1);
  assert.equal(page.recall!.prompts[0]!.answer, "Another example with the target phrase.");
  const invalid = mixed.replace("换一个具体情境", "ＳＴＯＰ");
  const preview = recallPreview(splitCards(invalid)[0]!);
  assert.equal(preview.kind, "recall");
  assert.equal(preview.recall, undefined);
});

test("回忆页缺失字段或引用无效时不吞掉原文，旧卡兼容结构标签后未写冒号", () => {
  assert.equal(parse(seven.replace("场景 2", "场景 9")), undefined);
  assert.equal(parse(seven.replace("想表达", "其他")), undefined);
  const legacy = parse(template.replace("**常用结构**：", "**常用结构** "));
  assert.equal(legacy?.[1]?.rows[2]?.text, "`表达 + 成分`");
});
