import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { splitCards } from "../src/cards.ts";
import { englishPages } from "../src/english.ts";

const template = readFileSync(new URL("../templates/英语知识卡片模板.md", import.meta.url), "utf8");
const parse = (input: string) => englishPages(splitCards(input, "You're not + doing"));

test("英语模板按六页显示，保留原句、译文、缩进例子、题目和双链", () => {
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
