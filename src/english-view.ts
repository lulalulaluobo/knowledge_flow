import { Component, MarkdownRenderer, setIcon, type App, type TFile } from "obsidian";
import type { EnglishPage } from "./english.ts";

function renderRecall(article: HTMLElement, page: EnglishPage, component: Component) {
  const top = article.createDiv({ cls: "kf-recall-top" });
  top.createDiv({ cls: "kf-kicker", text: "主动回忆" });
  const recall = page.recall;
  if (!recall) {
    article.createDiv({ cls: "kf-copy", text: "暂时没有可用的中文场景，请检查原文中的回忆提示。" });
    return;
  }
  article.createEl("h1", { cls: "kf-heading", text: "换作你，会怎么说？" });
  const body = article.createDiv({ attr: { "aria-live": "polite", "aria-atomic": "true" } });
  const scene = body.createDiv({ cls: "kf-recall-scene" });
  const quote = body.createDiv({ cls: "kf-quote" });
  quote.createDiv({ cls: "kf-kicker", text: "你想表达" });
  const goal = quote.createDiv({ cls: "kf-recall-goal" });
  const update = () => {
    const prompt = recall.prompts[recall.selected]!;
    scene.setText(prompt.scene);
    goal.setText(prompt.goal);
  };
  if (recall.prompts.length > 1) {
    const change = top.createEl("button", { cls: "knowledge-flow-button kf-recall-switch", attr: { type: "button" } });
    setIcon(change.createSpan({ cls: "knowledge-flow-button-icon", attr: { "aria-hidden": "true" } }), "repeat-2");
    change.createSpan({ text: "换个场景" });
    component.registerDomEvent(change, "click", () => {
      recall.selected = (recall.selected + 1) % recall.prompts.length;
      update();
    });
  }
  update();
}

// 核心页可能已预加载，显示前按最新选中的场景填入答案。
export function syncRecallAnswer(article: HTMLElement, page?: EnglishPage) {
  if (page?.kind !== "core" || !page.recall) return;
  const prompt = page.recall.prompts[page.recall.selected]!;
  article.querySelector<HTMLElement>(".kf-recall-answer")?.setText(prompt.answer);
}

// 旧例句没有显式高亮时，只标记标题中可确认的英文片段，保留译文与链接。
function markPhrase(el: HTMLElement, title: string): void {
  if (el.querySelector("mark, strong")) return;
  const phrase = title.split(/\s+\+\s+|\s+vs\s+/i)[0]!.trim();
  if (!/^[a-z][a-z '’-]+$/i.test(phrase)) return;
  const pattern = new RegExp("\\b" + phrase.replace(/['’]/g, "['’]") + (title.endsWith("+ doing") ? "(?: [a-z]+ing)?" : "") + "\\b", "i");
  const walker = el.ownerDocument.createTreeWalker(el, 4); // SHOW_TEXT
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    const match = pattern.exec(text.data);
    if (!match || text.parentElement?.closest("a,code")) continue;
    const part = text.splitText(match.index);
    part.splitText(match[0].length);
    const mark = el.ownerDocument.createElement("mark");
    part.replaceWith(mark);
    mark.append(part);
    return;
  }
}

export async function renderEnglishPage(app: App, file: TFile, page: EnglishPage, article: HTMLElement, component: Component): Promise<void> {
  article.addClass("kf-page");
  article.dataset.page = page.kind;
  if (page.kind === "recall") {
    renderRecall(article, page, component);
    return;
  }
  const field = async (parent: HTMLElement, cls: string, markdown: string) => {
    const el = parent.createDiv({ cls: "kf-field markdown-rendered " + cls });
    await MarkdownRenderer.render(app, markdown, el, file.path, component);
    return el;
  };
  const intro = page.kind === "core";
  article.createDiv({ cls: "kf-kicker", text: intro ? page.title : file.basename });
  const head = article.createDiv({ cls: "kf-head" });
  const heading = head.createEl("h1", { cls: "kf-heading" });
  if (intro) heading.setText(file.basename);
  else page.title.split("`").forEach((text, i) => {
    if (i % 2) heading.createSpan({ text });
    else heading.appendText(text);
  });
  if (intro) {
    const [meaning, example] = page.rows;
    if (!meaning || !example) return;
    if (page.recall) {
      const answer = article.createDiv({ cls: "kf-recall-check" });
      answer.createDiv({ cls: "kf-kicker", text: "刚才可以这样说" });
      answer.createDiv({ cls: "kf-recall-answer kf-sentence" });
      syncRecallAnswer(article, page);
    }
    await field(article, "kf-meaning", meaning.label);
    if (meaning.text) await field(article, "kf-copy", meaning.text);
    const quote = article.createDiv({ cls: "kf-quote" });
    await field(quote, "kf-sentence", example.text);
    await field(quote, "kf-translation", example.translation!);
    return;
  }
  if (page.hint) await field(article, "kf-hint", page.hint);
  if (page.kind === "examples") {
    const toggle = head.createEl("button", { cls: "knowledge-flow-button kf-translate", attr: { type: "button" } });
    const icon = toggle.createSpan({ cls: "knowledge-flow-button-icon" });
    const label = toggle.createSpan();
    const update = (hidden: boolean) => {
      article.toggleClass("kf-hide-translation", hidden);
      toggle.setAttribute("aria-expanded", String(!hidden));
      setIcon(icon, hidden ? "eye-off" : "eye");
      label.setText(hidden ? "显示译文" : "隐藏译文");
    };
    update(false);
    component.registerDomEvent(toggle, "click", () => update(!article.hasClass("kf-hide-translation")));
  }
  for (const [i, row] of page.rows.entries()) {
    const group = article.createDiv({ cls: "kf-row" });
    const meta = row.label === "出处" || row.label === "关联卡片";
    if (meta) group.addClass("kf-meta");
    if (row.label === "避坑" || row.label === "使用边界") group.addClass("kf-tip");
    if (row.label.startsWith("❌")) group.addClass("kf-warning");
    if (row.label === "常用结构") group.addClass("kf-formula");
    const label = group.createDiv({ cls: "kf-label" });
    if (["examples", "quiz", "answers"].includes(page.kind) && !meta) {
      label.createSpan({ cls: "kf-num", text: String(i + 1).padStart(2, "0") });
    }
    const key = row.label.replace(/^[❌✅]\s*/, "").replace(/^`(\[\[.+?\]\])`$/, "$1");
    await field(label, "kf-key", key);
    if (row.gloss) await field(label, "kf-gloss", row.gloss);
    if (row.text) {
      const sentence = row.translation || row.label === "参考表达";
      const text = await field(group, sentence ? "kf-sentence" : "kf-copy", row.text);
      if (page.kind === "examples") markPhrase(text, file.basename);
    }
    if (row.translation) await field(group, "kf-translation", row.translation);
    if (row.details) await field(group, "kf-details", row.details);
  }
}
