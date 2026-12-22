import { App, Modal, type TFile } from "obsidian";
import { plan, report, type Position } from "./study.ts";
import type { Store } from "./store.ts";

type Tab = "今日复习" | "收藏" | "历史" | "报告";
export class StudyModal extends Modal {
  private dueTimer?: number;

  constructor(app: App, private store: Store, private files: ReadonlySet<TFile>,
    private jump: (file: TFile, p?: Position) => void,
    private start: (queue: TFile[]) => void, private changed: () => void) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("学习");
    this.contentEl.addClass("kf-hub");
    this.render("今日复习");
  }

  onClose(): void {
    window.clearTimeout(this.dueTimer);
  }

  private render(tab: Tab): void {
    window.clearTimeout(this.dueTimer);
    const root = this.contentEl;
    root.empty();
    const tabs = root.createDiv({ cls: "kf-tabs" });
    for (const name of ["今日复习", "收藏", "历史", "报告"] as const) {
      const button = tabs.createEl("button", { text: name, attr: { "aria-pressed": String(name === tab) } });
      button.onclick = () => this.render(name);
    }
    const now = Date.now();
    const list = root.createDiv({ cls: "kf-list" });
    const caption = (text: string) => list.createEl("p", { text, cls: "kf-caption" });
    function batches<T>(items: T[], draw: (item: T) => void) {
      let offset = 0;
      const more = () => {
        items.slice(offset, offset + 40).forEach(draw);
        offset += 40;
        if (offset >= items.length) return;
        const button = list.createEl("button", {text:"加载更多", cls:"kf-begin"});
        button.onclick = () => { button.remove(); more(); };
      };
      more();
    }
    const row = (file: TFile, detail: string, p?: Position) => {
      const line = list.createDiv({cls: "kf-row"});
      const link = line.createEl("button", {cls:"kf-link", attr:{title:file.path}});
      link.createEl("strong", {text: file.basename});
      link.createEl("small", {text: detail});
      link.onclick = () => { this.close(); this.jump(file, p); };
      return line;
    };
    if (tab === "今日复习") {
      const {due, done, upcoming} = plan(this.files, this.store.notes, now);
      if (upcoming && upcoming - now <= 86_400_000) {
        this.dueTimer = window.setTimeout(() => this.render("今日复习"), upcoming - now + 50);
      }
      caption(`当前范围 · 今日已自评 ${done} 篇 · 待复习 ${due.length} 篇`);
      if (due.length) {
        const progress = list.createEl("progress");
        progress.max = due.length + done;
        progress.value = done;
        const begin = list.createEl("button", { text: "按到期顺序开始", cls: "mod-cta kf-begin" });
        begin.onclick = () => { this.close(); this.start(due); };
        caption("按整篇自评后自动进入下一篇。跳过的笔记仍会留在待复习列表。");
        batches(due, file => {
          const time = this.store.notes.get(file.path)!.stats.nextReviewAt!;
          row(file, "到期于 " + new Date(time).toLocaleString());
        });
      } else {
        list.createEl("h3", {text: "暂时没有到期的笔记"});
        if (upcoming) caption("下一篇将在 " + new Date(upcoming).toLocaleString() + " 到期。");
        caption("首次阅读满 5 秒后，次日进入复习。选择「忘了」会在 10 分钟后再练。");
      }
      return;
    }
    if (tab === "报告") {
      const summary = list.createDiv();
      const draw = (count: number) => {
        summary.empty();
        const range = summary.createDiv({cls:"kf-tabs"});
        for (const period of [7, 30]) {
          range.createEl("button", {text: "近 " + period + " 天", attr: {"aria-pressed": String(count === period)}})
            .onclick = () => draw(period);
        }
        const {days, levels, distinct, active, minutes} = report(this.files, this.store.notes, now, count);
        summary.createEl("h3", { text: `学习 ${active} 天 · 阅读 ${distinct} 篇 · ${minutes} 分钟` });
        const heat = summary.createDiv({cls:"kf-heat"});
        const detail = summary.createEl("p", {cls:"kf-caption", attr:{"aria-live":"polite"}});
        for (const {date, reads, seconds} of days) {
          const description = `${date} · 有效阅读 ${reads} 篇 · ${Math.round(seconds)} 秒`;
          const cell = heat.createEl("button", {text:date.slice(-2), attr:{title:description, "aria-label":description}});
          cell.dataset.level = String(reads >= 6 ? 3 : reads >= 3 ? 2 : reads ? 1 : 0);
          const show = () => detail.setText(description);
          cell.onclick = show;
          cell.onfocus = show;
          detail.setText(description);
        }
        summary.createEl("h3", {text:"当前掌握度"});
        for (const [label, value] of Object.entries(levels)) {
          const line = summary.createDiv({cls:"kf-row"});
          line.createSpan({text:label});
          const bar = line.createEl("progress", {attr:{"aria-label":label}});
          bar.max = Math.max(1, this.files.size);
          bar.value = value;
          line.createSpan({text:value + " 篇"});
        }
        summary.createEl("p", { cls:"kf-caption", text:"统计当前筛选范围。颜色越深，阅读篇数越多。点击日期查看详情。最近自评为「记住了」且记忆稳定性达到 7 天计为已掌握。" });
      };
      draw(30);
      return;
    }
    const entries = tab === "收藏" ? this.store.favorites : this.store.history;
    const files = new Map([...this.files].map(file => [file.path, file]));
    const visible = entries.filter(p => files.has(p.path));
    caption(`当前范围 · ${visible.length} 条`);
    if (!visible.length) caption(tab === "收藏" ? "点击阅读页的星标，收藏当前卡片。" : "还没有阅读记录。");
    batches(visible, p => {
      const line = row(files.get(p.path)!, `第 ${p.index + 1} 张 · ${p.title} · ${new Date(p.time).toLocaleString()}`, p);
      if (tab === "收藏") line.createEl("button", { text:"移除" }).onclick = () => {
        if (this.store.favorites.includes(p)) this.store.toggleFavorite(p);
        this.changed();
        this.render(tab);
      };
    });
  }
}
