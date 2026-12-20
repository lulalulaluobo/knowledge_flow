export type CardKind = "intro" | "section" | "callout" | "note";

export interface Card {
  kind: CardKind;
  /** 卡片所属的标题；没有标题的导语或分隔线后独立段落为空。 */
  section?: string;
  markdown: string;
  answer?: string;
}

export interface Template {
  tag: string;
  label: string;
  reveal: string;
  marker: string;
}

export function parseTemplates(text: string): Template[] {
  const tags = new Set<string>();
  return text.split(/\r?\n/).filter(line => line.trim()).map(line => {
    const [raw, label, reveal, marker, extra] = line.split("|").map(s => s.trim());
    const tag = raw?.replace(/^#/, "");
    if (!tag || /\s/.test(tag) || tags.has(tag) || !label || !reveal || !marker || extra !== undefined) {
      throw new Error("每行填写唯一标签、名称、按钮文字、答案分隔行，用 | 分开。");
    }
    if (BREAK.test(marker) || FENCE.test(marker) || HEADING.test(marker) || CALLOUT.test(marker) || marker.includes("%%")) {
      throw new Error("答案分隔行与 Markdown 拆卡规则冲突，请改用 === 或 :::。");
    }
    tags.add(tag);
    return { tag, label, reveal, marker };
  });
}

export function withAnswer(card: Card, marker: string): Card {
  const lines = card.markdown.split(/\r?\n/);
  let fence: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (fence) {
      if (isFenceClose(line, fence)) fence = undefined;
      continue;
    }
    fence = FENCE.exec(line)?.[1];
    if (!fence && line.trimEnd() === marker) {
      const markdown = lines.slice(0, i).join("\n").trimEnd();
      const answer = lines.slice(i + 1).join("\n").trimEnd();
      if (markdown.trim() && answer.trim()) return { ...card, markdown, answer };
    }
  }
  return card;
}

interface Chunk {
  kind: CardKind;
  section?: string;
  heading?: { level: number; text: string };
  headingOnly?: boolean;
  lines: string[];
}

const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^(#{1,2})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const CALLOUT = /^ {0,3}>[ \t]*\[![^\]]+\]/;
const QUOTE = /^ {0,3}>/;
const BREAK = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

export function stripFrontmatter(markdown: string): string {
  const match = FRONTMATTER.exec(markdown);
  return match ? markdown.slice(match[0].length) : markdown;
}

/** 卡片来源行使用的纯文本标题。 */
export function plainHeading(text: string): string {
  return text
    .replace(/!?\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/!?\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~=]+/g, "")
    .trim();
}

const blank = (line: string) => line.trim() === "";

function isFenceClose(line: string, fence: string): boolean {
  const close = FENCE.exec(line);
  return !!close && close[1]![0] === fence[0] && close[1]!.length >= fence.length && line.trim() === close[1];
}

/** 移除代码块之外的 Obsidian 注释（%%...%%），保留代码块内的百分号。 */
function stripComments(markdown: string): string[] {
  const output: string[] = [];
  let fence: string | undefined;
  let inComment = false;

  for (const raw of markdown.split(/\r?\n/)) {
    if (fence) {
      output.push(raw);
      if (isFenceClose(raw, fence)) fence = undefined;
      continue;
    }

    let line = raw;
    if (inComment) {
      const end = line.indexOf("%%");
      if (end === -1) continue;
      inComment = false;
      line = line.slice(end + 2);
    }

    // 处理当前行中可能成对或跨行的 %% 注释。
    let cleaned = "";
    let cursor = 0;
    while (cursor < line.length) {
      const open = line.indexOf("%%", cursor);
      if (open === -1) {
        cleaned += line.slice(cursor);
        break;
      }
      cleaned += line.slice(cursor, open);
      const close = line.indexOf("%%", open + 2);
      if (close === -1) {
        inComment = true;
        break;
      }
      cursor = close + 2;
    }

    if (cleaned.length > 0 || raw.length === 0) {
      const opening = FENCE.exec(cleaned);
      if (opening) fence = opening[1];
      output.push(cleaned);
    }
  }

  return output;
}

/**
 * 按一级/二级标题、顶格 callout 和分隔线把笔记拆成卡片。
 * 代码块与注释中的内容不参与拆分；只有标题、紧跟 callout 或子标题的小节会合并成一张卡片。
 */
export function splitCards(markdown: string, title?: string): Card[] {
  const lines = stripComments(stripFrontmatter(markdown));
  const titleText = title === undefined ? undefined : plainHeading(title);
  const chunks: Chunk[] = [];
  let section: string | undefined;
  let current: Chunk = { kind: "intro", lines: [] };
  let fence: string | undefined;
  let inCallout = false;
  let hasContent = false;
  const start = (chunk: Chunk) => {
    chunks.push(current);
    current = chunk;
  };

  for (const line of lines) {
    if (fence) {
      current.lines.push(line);
      if (isFenceClose(line, fence)) fence = undefined;
      continue;
    }
    if (inCallout) {
      if (QUOTE.test(line)) {
        current.lines.push(line);
        continue;
      }
      inCallout = false;
      start({ kind: "note", section, lines: [] });
    }
    const opening = FENCE.exec(line);
    if (opening) {
      fence = opening[1];
      hasContent = true;
      current.headingOnly = false;
      current.lines.push(line);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const text = plainHeading(heading[2]!);
      // 开头与文件名相同的一级标题由阅读页显示，不单独成卡，也不污染后续卡片的章节名。
      if (!hasContent && level === 1 && titleText !== undefined && text === titleText) {
        hasContent = true;
        continue;
      }
      hasContent = true;
      section = text;
      start({ kind: "section", section: text, heading: { level, text }, headingOnly: true, lines: [line] });
      continue;
    }
    if (CALLOUT.test(line)) {
      hasContent = true;
      inCallout = true;
      start({ kind: "callout", section, lines: [line] });
      continue;
    }
    if (BREAK.test(line)) {
      const previous = current.lines[current.lines.length - 1];
      // 紧跟段落的 --- 是 Setext 标题下划线，不是分隔线。
      if (previous === undefined || blank(previous) || line.trim()[0] !== "-") {
        section = undefined;
        start({ kind: "note", lines: [] });
        continue;
      }
    }
    if (!blank(line)) {
      hasContent = true;
      current.headingOnly = false;
    }
    current.lines.push(line);
  }
  chunks.push(current);

  const filled = chunks.map((chunk) => {
    const trimmed = [...chunk.lines];
    while (trimmed.length && blank(trimmed[0]!)) trimmed.shift();
    while (trimmed.length && blank(trimmed[trimmed.length - 1]!)) trimmed.pop();
    return { ...chunk, lines: trimmed };
  }).filter((chunk) => chunk.lines.length > 0);

  const cards: Card[] = [];
  for (let i = 0; i < filled.length; i++) {
    const chunk = filled[i]!;
    const next = filled[i + 1];
    const canMerge = !!chunk.headingOnly && !!chunk.heading && !!next && (
      (!next.heading && next.section === chunk.section)
      || (!!next.heading && next.heading.level > chunk.heading.level)
    );
    if (canMerge) {
      next.lines.unshift(...chunk.lines, "");
      next.kind = "section";
      continue;
    }
    cards.push({
      kind: chunk.kind,
      ...(chunk.section === undefined ? {} : { section: chunk.section }),
      markdown: chunk.lines.join("\n"),
    });
  }
  return cards;
}
