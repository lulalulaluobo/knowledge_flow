import type { Card } from "./cards.ts";

const KINDS = ["core", "structure", "compare", "examples", "quiz", "answers"] as const;
export interface EnglishRow {
  label: string;
  text: string;
  translation?: string;
  gloss?: string;
  details?: string;
}
export interface EnglishPage {
  kind: typeof KINDS[number] | "recall";
  title: string;
  hint?: string;
  rows: EnglishRow[];
  recall?: { prompts: RecallPrompt[]; selected: number };
}
interface RecallPrompt {
  scene: string;
  goal: string;
  answer: string;
}

const RECALL = /^>\s*\[!question\]\s*主动回忆\s*$/i;

export function startsWithRecall(cards: readonly Card[], tagged = false): boolean {
  const first = cards[0]?.markdown ?? "";
  if (!RECALL.test(first.split("\n", 1)[0] ?? "")) return false;
  return tagged || /^>\s*\[!abstract\]/i.test(cards[1]?.markdown ?? "")
    || /\*\*场景\s*\d+\*\*/.test(first);
}

// 场景编号指向「场景例句」，复用原句，接话练习只取回应。
function recallPage(markdown: string, examples?: EnglishRow[]): EnglishPage | undefined {
  const [heading, ...lines] = markdown.split("\n");
  if (!heading || !RECALL.test(heading) || !lines.length || lines.length % 2) return;
  const prompts: RecallPrompt[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const scene = /^>\s*-\s+\*\*场景\s*([1-9]\d*)\*\*[：:]\s*(.+)$/.exec(lines[i]!);
    const goal = /^>\s*-\s+\*\*想表达\*\*[：:]\s*(.+)$/.exec(lines[i + 1]!);
    if (!scene || !goal) return;
    const example = examples?.[Number(scene[1]) - 1];
    const response = example?.text.split(/\s+(?:B:|—)\s+/).pop();
    const answer = response?.replace(/==|\*+|`/g, "").trim() ?? "";
    if (examples && !answer) return;
    // 中文提示即使被手动改入英文，也不能在回忆页显示出来。
    if (/[a-zａ-ｚＡ-Ｚ]/i.test(scene[2]! + goal[1]!)) continue;
    prompts.push({ scene: scene[2]!, goal: goal[1]!, answer });
  }
  if (!prompts.length) return;
  return { kind: "recall", title: "主动回忆", rows: [], recall: { prompts, selected: 0 } };
}

// 后续章节格式不完整时，仍独立展示中文首屏，其余页按原始 Markdown 阅读。
export function recallPreview(card: Card): EnglishPage {
  return recallPage(card.markdown) ?? { kind: "recall", title: "主动回忆", rows: [] };
}

// 只识别模板约定的字段，字段内容仍交给 Obsidian 处理双链、强调和高亮。
function core(markdown: string): EnglishPage | undefined {
  const match = /^>\s*\[!abstract\]\s*([^\n]+)\n>\s*\*\*(.+?)\*\*(.*)\n>\s*- \*\*原句\*\*：(.+)\n>\s*- \*\*译文\*\*：(.+)$/i.exec(markdown);
  if (!match) return;
  return {
    kind: "core", title: match[1]!.trim(),
    rows: [
      { label: match[2]!, text: match[3]!.replace(/^\s*——/, "").trim() },
      { label: "原句", text: match[4]!, translation: match[5]! },
    ],
  };
}

function section(card: Card, index: number): EnglishPage | undefined {
  const kind = KINDS[index];
  if (!kind || kind === "core") return;
  const [heading, ...lines] = card.markdown.split("\n");
  const title = heading?.match(/^##\s+(\d+)\s+(.+)$/);
  if (!title || title[1] !== String(index)) return;
  const page: EnglishPage = { kind, title: title[2]!, rows: [] };
  const body = lines.filter(line => line.trim());
  if (kind === "quiz") {
    page.hint = body.shift()?.match(/^>\s*\[!question\]\s*(.+)$/i)?.[1];
    if (!page.hint || body.some(line => !line.startsWith(">"))) return;
  }
  for (const raw of body) {
    const line = kind === "quiz" ? raw.replace(/^> ?/, "") : raw;
    const previous = page.rows[page.rows.length - 1];
    if (previous && /^\s+(?:- |\d+\. )/.test(line) && kind !== "examples") {
      previous.details = [previous.details, line.trim()].filter(Boolean).join("\n");
      continue;
    }
    const source = kind === "answers" && /^- (出处|关联卡片)：(.+)$/.exec(line);
    if (source) {
      page.rows.push({ label: source[1]!, text: source[2]! });
      continue;
    }
    const match = /^(?:- |\d+\. )\*\*(.+?)\*\*：\s*(.*)$/.exec(line)
      // 旧笔记在结构标签后直接跟示例或括号说明，未写冒号。
      ?? (kind === "structure" ? /^- \*\*(.+?)\*\*\s*((?:`|（).+)$/.exec(line) : null);
    if (!match) return;
    const row: EnglishRow = { label: match[1]!, text: match[2]! };
    if (kind === "compare") {
      const contrast = /^(`[^`]+`)（(.+)）$/.exec(row.label);
      if (contrast) {
        row.label = contrast[1]!;
        row.gloss = contrast[2];
      }
    }
    if (kind === "examples" || (kind === "answers" && row.label === "参考表达")) {
      const pair = /^(\*.+\*)\s*（(.+)）\s*$/.exec(row.text);
      if (!pair && kind === "examples") return;
      if (pair) {
        row.text = pair[1]!;
        row.translation = pair[2]!;
      }
    }
    page.rows.push(row);
  }
  if (!page.rows.length || page.rows.some(row => !row.text && !row.details)) return;
  return page;
}

/** 结构不完整时整篇走标准 Markdown 阅读，避免忽略模板外的文字。 */
export function englishPages(cards: readonly Card[]): EnglishPage[] | undefined {
  const hasRecall = cards.length === KINDS.length + 1;
  if (!hasRecall && cards.length !== KINDS.length) return;
  const body = hasRecall ? cards.slice(1) : cards;
  const pages = body.map((card, i) => i ? section(card, i) : core(card.markdown));
  if (!pages.every((page): page is EnglishPage => !!page)) return;
  if (pages[1]?.title !== "直觉与结构" || pages[3]?.title !== "场景例句"
    || pages[4]?.title !== "复习自测" || pages[5]?.title !== "答案与延伸") return;
  if (!hasRecall) return pages;
  const recall = recallPage(cards[0]!.markdown, pages[3].rows);
  if (!recall) return;
  pages[0]!.recall = recall.recall;
  return [recall, ...pages];
}
