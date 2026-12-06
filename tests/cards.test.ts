import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { plainHeading, splitCards, stripFrontmatter } from "../src/cards.ts";

test("按标题、顶格 callout 和分隔线拆出知识卡片，并合并仅含标题+callout 的小节", () => {
  const sample = [
    "---",
    "type: knowledge-card",
    "tags: [长期主义]",
    "---",
    "",
    "> [!abstract] 一句话核心",
    "> **在没有反馈的日子里，持续做认为对的事。**",
    "",
    "## 1 为什么会死在「沉默期」",
    "",
    "- 杀死行动力的不是困难，而是虚无。",
    "- 大脑天生依赖即时反馈。",
    "",
    "## 2 没有反馈时，如何继续坚持",
    "",
    "1. 建立内部自供电。",
    "2. 区分坚持与顺势而为。",
    "",
    "## 3 判断尺：无反馈测试",
    "",
    "> [!tip] 每次想放弃时问自己",
    "> 1. 没有外部反馈还愿意做吗？",
    "> 2. 是方向被证伪，还是进入沉默期？",
    "",
    "---",
    "",
    "**出处与延伸**",
    "- 关联概念：[[复利曲线]]",
  ].join("\n");

  const cards = splitCards(sample, "沉默期：在没有反馈时继续做对的事");
  assert.equal(cards.length, 5);
  assert.equal(cards[0]!.kind, "callout");
  assert.equal(cards[0]!.section, undefined);
  assert.match(cards[0]!.markdown, /^> \[!abstract\]/);

  assert.equal(cards[1]!.kind, "section");
  assert.equal(cards[1]!.section, "1 为什么会死在「沉默期」");
  assert.match(cards[1]!.markdown, /^## 1 为什么/);

  assert.equal(cards[2]!.kind, "section");
  assert.equal(cards[2]!.section, "2 没有反馈时，如何继续坚持");

  assert.equal(cards[3]!.kind, "section");
  assert.equal(cards[3]!.section, "3 判断尺：无反馈测试");
  assert.match(cards[3]!.markdown, /^## 3 判断尺：无反馈测试\n\n> \[!tip\]/);

  assert.equal(cards[4]!.kind, "note");
  assert.equal(cards[4]!.section, undefined);
  assert.match(cards[4]!.markdown, /^\*\*出处与延伸\*\*/);
});

test("知识卡片模板跳过注释，拆出 5 张结构清晰的卡片", () => {
  const template = readFileSync(new URL("../templates/知识卡片模板.md", import.meta.url), "utf8");
  const cards = splitCards(template, "知识卡片模板");
  assert.equal(cards.length, 5);
  assert.deepEqual(cards.map((card) => card.kind), ["callout", "section", "section", "section", "section"]);
  assert.ok(cards.every((card) => !card.markdown.includes("%%")));
  assert.match(cards[3]!.markdown, /^## 3 判断尺\n\n> \[!tip\]/);
});

test("开头与文件名相同的一级标题不单独成卡，也不污染后续卡片的章节名", () => {
  const markdown = [
    "# 读过的笔记",
    "",
    "开篇导语。",
    "",
    "> [!tip] 第一条要点",
    "> 内容一。",
    "",
    "> [!quote] 第二条要点",
    "> 内容二。",
    "",
    "## 第二节",
    "",
    "正文。",
    "### 三级标题不拆卡",
    "细节。",
  ].join("\n");

  const cards = splitCards(markdown, "读过的笔记");
  assert.equal(cards.length, 4);
  assert.equal(cards[0]!.kind, "intro");
  assert.equal(cards[0]!.markdown, "开篇导语。");
  assert.equal(cards[1]!.kind, "callout");
  assert.equal(cards[1]!.section, undefined);
  assert.equal(cards[2]!.kind, "callout");
  assert.equal(cards[2]!.section, undefined);
  assert.equal(cards[3]!.kind, "section");
  assert.equal(cards[3]!.section, "第二节");
  assert.match(cards[3]!.markdown, /### 三级标题不拆卡/);
});

test("代码块内的标题、callout、分隔线和百分号注释不参与拆卡", () => {
  const markdown = [
    "## 示例",
    "",
    "```markdown",
    "## 代码里的标题",
    "> [!note] 代码里的 callout",
    "---",
    "%% 代码里的百分号 %%",
    "```",
    "",
    "%% 正文外的隐藏注释",
    "多行注释内容 %%",
    "补充一句。",
  ].join("\n");

  const cards = splitCards(markdown, "代码测试");
  assert.equal(cards.length, 1);
  assert.match(cards[0]!.markdown, /## 代码里的标题/);
  assert.match(cards[0]!.markdown, /%% 代码里的百分号 %%/);
  assert.doesNotMatch(cards[0]!.markdown, /隐藏注释/);
  assert.match(cards[0]!.markdown, /补充一句。/);
});

test("Setext 下划线不当成分隔线，空标题不跨分隔线合并，嵌套空标题合并到正文卡片", () => {
  const markdown = [
    "Setext 标题",
    "---",
    "紧随其后的正文。",
    "",
    "## 独立空标题",
    "",
    "---",
    "",
    "分隔线后的独立段。",
    "",
    "# 第一章",
    "",
    "## 1.1 开场",
    "",
    "> [!info] 提示",
    "> 合并在一起。",
  ].join("\n");

  const cards = splitCards(markdown, "边界测试");
  assert.equal(cards.length, 4);
  assert.match(cards[0]!.markdown, /Setext 标题\n---/);
  assert.equal(cards[1]!.markdown, "## 独立空标题");
  assert.equal(cards[2]!.markdown, "分隔线后的独立段。");
  assert.equal(cards[2]!.section, undefined);
  assert.match(cards[3]!.markdown, /^# 第一章\n\n## 1\.1 开场\n\n> \[!info\] 提示/);
});

test("空 frontmatter、纯注释和纯文本标题解析正常", () => {
  assert.equal(stripFrontmatter("---\n---\n正文"), "正文");
  assert.deepEqual(splitCards("---\n---\n\n%% 仅注释 %%", "空笔记"), []);
  assert.equal(plainHeading("[[概念页|别名]] 与 [文档](https://example.com) **重点**"), "别名 与 文档 重点");
});
