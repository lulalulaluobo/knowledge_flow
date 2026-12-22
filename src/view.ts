import { Component, ItemView, MarkdownRenderer, Menu, Notice, Platform, Scope, parseFrontMatterTags, setIcon, type TFile, type WorkspaceLeaf } from "obsidian";
import { FuzzySuggestModal } from "obsidian";
import { groupOf, studyTitle, topicLibrary, topicRoot } from "./topics.ts";
import { splitCards, parseTemplates, withAnswer, type Card } from "./cards.ts";
import { gradeNote, grades, intervalLabel, previewGrade, locate, position, sameCard, type Position, type Grade } from "./study.ts";
import { StudyModal } from "./study-modal.ts";
import { englishPages, recallPreview, startsWithRecall, type EnglishPage } from "./english.ts";
import { renderEnglishPage, syncRecallAnswer } from "./english-view.ts";
import type KnowledgeFlowPlugin from "./main.ts";
import type { NotePreference } from "./preferences.ts";
import { ReadingOrder, swipeDirection } from "./reading-order.ts";
import type { Recommendation, RecommendationReason } from "./recommender.ts";
import { ReadingSession } from "./tracker.ts";

export const VIEW_TYPE = "knowledge-flow";
const INTERACTIVE = "a, button, input, textarea, select, summary, [contenteditable], [role=button]";
const REASON_LABELS: Record<RecommendationReason, string> = {
  direct: "直接关联",
  indirect: "间接关联",
  review: "到期复习",
  lowExposure: "低曝光",
  random: "随机探索",
};
const FEEDBACK: Record<NotePreference, { label: string; icon: string }> = {
  normal: { label: "默认推荐", icon: "bookmark" },
  important: { label: "重要", icon: "bookmark-check" },
  less: { label: "减少推荐", icon: "bookmark-minus" },
};
const TRANSITION = { duration: 280, easing: "cubic-bezier(0.22, 0.8, 0.24, 1)" };
const SPRING_BACK = { duration: 180, easing: "cubic-bezier(0.22, 0.8, 0.24, 1)" };
const MAX_SEGMENTS = 12;

function readerButton(parent: HTMLElement, label: string, icon: string, text?: string): HTMLButtonElement {
  const button = parent.createEl("button", {
    cls: "knowledge-flow-button",
    attr: { type: "button", "aria-label": label, title: label },
  });
  setIcon(button.createSpan({ cls: "knowledge-flow-button-icon", attr: { "aria-hidden": "true" } }), icon);
  if (text) button.createSpan({ cls: "knowledge-flow-button-text", text });
  return button;
}

interface Gesture {
  id: number;
  x: number;
  y: number;
  atTop: boolean;
  atBottom: boolean;
  maxHorizontal: number;
  generation: number;
  dragging: boolean;
  offset: number;
}

/** 一张已渲染的卡片。每张卡片是独立的滚动容器，切换时新旧两张同时参与动画。 */
interface Slide {
  file: TFile;
  mtime: number;
  split: boolean;
  index: number;
  cards: readonly Card[];
  pages?: EnglishPage[];
  management?: boolean;
  el: HTMLElement;
  article: HTMLElement;
  path: HTMLElement;
  reason: HTMLElement;
  component: Component;
}

export class KnowledgeFlowView extends ItemView {
  private readonly order = new ReadingOrder<TFile>();
  private readonly cardCache = new Map<TFile, { mtime: number; split: boolean; cards: readonly Card[] }>();
  private readonly pageCache = new WeakMap<readonly Card[], EnglishPage[] | null>();
  private current?: Position;
  private resume = true;
  private star!: HTMLButtonElement;
  private hub!: HTMLButtonElement;
  private ratings!: HTMLElement;
  private refreshRatingsAt = 0;
  private queue?: TFile[];
  private exitReview!: HTMLButtonElement;
  private readonly lastIndex = new WeakMap<TFile, number>();
  private reader!: HTMLElement;
  private body!: HTMLElement;
  private mode!: HTMLSelectElement;
  private topic!: HTMLSelectElement;
  private kind!: HTMLSelectElement;
  private picker!: HTMLButtonElement;
  private filtered: ReadonlySet<TFile> = new Set();
  private feedback!: HTMLButtonElement;
  private feedbackIcon!: HTMLElement;
  private fullscreenButton!: HTMLButtonElement;
  private restoreControls!: HTMLButtonElement;
  private feedbackMenu?: Menu;
  private progress!: HTMLProgressElement;
  private footer!: HTMLElement;
  private previous!: HTMLButtonElement;
  private next!: HTMLButtonElement;
  private skip!: HTMLButtonElement;
  private original!: HTMLButtonElement;
  private directory!: HTMLButtonElement;
  private studyBar!: HTMLElement;
  private handle!: HTMLElement;
  private note?: TFile;
  private reasonValue: RecommendationReason = "random";
  private slide?: Slide;
  private preloaded?: Slide;
  private pending?: { file: TFile; index: number; promise: Promise<Slide | undefined>; claimed: boolean };
  private activeTransition?: { finish: () => void };
  private listeners?: Component;
  private session?: ReadingSession;
  private generation = 0;
  private opened = false;
  private fullscreen = true;
  private controlsHidden = false;
  private busy = false;
  private ready = false;
  private tracking = false;
  private doc!: Document;
  private win!: Window;

  constructor(leaf: WorkspaceLeaf, private readonly plugin: KnowledgeFlowPlugin) {
    super(leaf);
    this.scope = new Scope(this.app.scope);
    this.scope.register([], "ArrowLeft", (event) => this.onArrow(event, -1, false));
    this.scope.register([], "ArrowRight", (event) => this.onArrow(event, 1, false));
    this.scope.register(["Shift"], "ArrowLeft", (event) => this.onArrow(event, -1, true));
    this.scope.register(["Shift"], "ArrowRight", (event) => this.onArrow(event, 1, true));
    this.scope.register([], "Escape", () => {
      if (!this.getFullscreenDocument()) return true;
      if (this.controlsHidden) this.showControls();
      else this.toggleFullscreen();
      return false;
    });
  }

  getViewType(): string { return VIEW_TYPE; }
  getDisplayText(): string { return "知识流"; }
  getIcon(): string { return "book-open"; }

  /** 当前卡片的滚动容器；没有卡片时为外层容器。 */
  private get scroller(): HTMLElement {
    return this.slide?.el ?? this.body;
  }

  async onOpen(): Promise<void> {
    this.opened = true;
    this.doc = this.contentEl.ownerDocument;
    this.win = this.doc.defaultView ?? window;
    this.contentEl.empty();
    this.contentEl.addClass("knowledge-flow-content");
    const listeners = this.listeners = this.addChild(new Component());
    this.reader = this.contentEl.createDiv({ cls: "knowledge-flow" });
    this.reader.tabIndex = 0;
    const header = this.reader.createEl("header", { cls: "knowledge-flow-header" });
    const filters = header.createDiv({ cls: "kf-topics" });
    this.topic = filters.createEl("select", { cls: "dropdown", attr: { "aria-label": "复习主题" } });
    this.kind = filters.createEl("select", { cls: "dropdown", attr: { "aria-label": "卡片类型" } });
    this.picker = readerButton(filters, "在当前范围选篇", "search", "选篇");
    listeners.registerDomEvent(this.topic, "change", () => {
      if (this.topic.value === "+") {
        const folders = this.plugin.store.folders;
        const root = topicRoot(folders);
        this.topic.value = "*";
        if (root && this.app.vault.getFolderByPath(root)) {
          this.plugin.setFolders([...folders, root]);
          new Notice("已添加 " + root + "。可在资料库移除此范围。");
        }
      }
      this.refreshLibrary();
    });
    listeners.registerDomEvent(this.kind, "change", () => this.refreshLibrary());
    listeners.registerDomEvent(this.picker, "click", () => {
      const view = this;
      const modal = new class extends FuzzySuggestModal<TFile> {
        getItems() { return [...view.filtered].sort((a,b) => a.path.localeCompare(b.path, "zh")); }
        getItemText(file: TFile) { return file.basename; }
        onChooseItem(file: TFile) {
          if (!view.opened || view.busy || !view.eligible(file)) return;
          view.queue = undefined;
          view.jump(file);
        }
      }(this.app);
      modal.setPlaceholder("搜索卡片，例如 OEE、8D 或巡检");
      modal.open();
    });
    const toolbar = header.createDiv({ cls: "knowledge-flow-toolbar" });
    this.mode = toolbar.createEl("select", { cls: "dropdown", attr: { "aria-label": "阅读模式" } });
    this.mode.createEl("option", { text: "随机", value: "random" });
    this.mode.createEl("option", { text: "关联漫游", value: "related" });
    this.mode.createEl("option", { text: "个人推荐", value: "mixed" });
    this.updateMode();
    listeners.registerDomEvent(this.mode, "change", () => {
      this.plugin.setMode(this.mode.value === "related" || this.mode.value === "mixed" ? this.mode.value : "random");
    });
    const controls = toolbar.createDiv({ cls: "knowledge-flow-controls" });
    const library = readerButton(controls, "资料库", "folder-open", "资料库");
    listeners.registerDomEvent(library, "click", () => this.plugin.configureLibrary());
    this.feedback = readerButton(controls, "推荐反馈", "bookmark");
    this.feedbackIcon = this.feedback.firstElementChild as HTMLElement;
    this.feedback.setAttribute("aria-haspopup", "menu");
    this.feedback.setAttribute("aria-expanded", "false");
    this.updatePreference();
    listeners.registerDomEvent(this.feedback, "click", () => this.showFeedback());
    this.fullscreenButton = readerButton(controls, "退出全屏", "minimize-2");
    this.fullscreenButton.addClass("knowledge-flow-fullscreen-button");
    listeners.registerDomEvent(this.fullscreenButton, "click", () => this.toggleFullscreen());
    const study = this.studyBar = header.createDiv({ cls: "knowledge-flow-toolbar kf-studybar" });
    const contents = readerButton(study, "卡片目录", "layers", "英语口语");
    const font = study.createEl("button", { cls: "knowledge-flow-button kf-font", text: "字",
      attr: { type: "button", "aria-label": "放大字号", "aria-pressed": "false" } });
    const source = readerButton(study, "打开原文", "file-text");
    const more = readerButton(study, "阅读设置与推荐反馈", "ellipsis");
    listeners.registerDomEvent(contents, "click", () => this.studyMenu(contents, true));
    listeners.registerDomEvent(source, "click", () => this.openOriginal());
    listeners.registerDomEvent(more, "click", () => this.studyMenu(more, false));
    listeners.registerDomEvent(font, "click", () => {
      font.setAttribute("aria-pressed", String(this.reader.classList.toggle("kf-large")));
    });
    this.progress = header.createEl("progress", {
      cls: "knowledge-flow-reading-progress",
      attr: { max: "100", "aria-label": "正文滚动进度" },
    });
    this.progress.hidden = true;

    this.body = this.reader.createDiv({ cls: "knowledge-flow-body" });
    this.footer = this.reader.createEl("footer", { cls: "knowledge-flow-footer" });
    const footerInner = this.footer.createDiv({ cls: "knowledge-flow-footer-inner" });
    const tools = footerInner.createDiv({ cls:"kf-tools" });
    this.hub = readerButton(tools, "学习", "graduation-cap", "学习");
    listeners.registerDomEvent(this.hub, "click", () => this.openStudy());
    this.star = readerButton(tools, "收藏当前卡片", "star");
    listeners.registerDomEvent(this.star, "click", () => {
      if (!this.current || !this.ready || this.busy) return;
      const added = this.plugin.store.toggleFavorite(this.current);
      new Notice(added ? "已收藏当前卡片" : "已取消收藏", 1200);
      this.saveStudy();
    });
    this.ratings = tools.createDiv({cls:"kf-ratings", attr:{"aria-label":"整篇记忆反馈", role:"group"}});
    for (const grade of Object.keys(grades) as Grade[]) {
      const button = this.ratings.createEl("button", { attr: { "data-grade": grade } });
      button.createSpan({ text: grades[grade] });
      button.createSpan({ cls: "kf-interval" });
      listeners.registerDomEvent(button, "click", () => this.rate(grade));
    }
    this.exitReview = readerButton(tools, "退出今日复习", "x");
    listeners.registerDomEvent(this.exitReview, "click", () => {
      this.queue = undefined;
      this.updateButtons();
      this.preloadNext();
    });
    const actions = footerInner.createDiv({ cls: "knowledge-flow-actions" });
    this.previous = readerButton(actions, "上一张", "chevron-left", "上一张");
    this.original = readerButton(actions, "打开原文", "external-link", "原文");
    this.original.addClass("knowledge-flow-original");
    this.skip = readerButton(actions, "跳过本篇", "chevrons-right");
    this.skip.addClass("knowledge-flow-skip");
    this.directory = actions.createEl("button", { cls: "knowledge-flow-button kf-directory",
      attr: { type: "button", "aria-label": "卡片目录" } });
    listeners.registerDomEvent(this.directory, "click", () => this.studyMenu(this.directory, true));
    this.next = readerButton(actions, "下一张", "chevron-right", "下一张");
    this.next.addClass("mod-cta", "knowledge-flow-next");
    const handle = this.handle = footerInner.createDiv({ cls: "knowledge-flow-handle", text: "上滑下一张 · 下滑上一张" });
    this.restoreControls = readerButton(this.reader, "显示阅读工具栏", "ellipsis");
    this.restoreControls.addClass("knowledge-flow-restore-controls");
    listeners.registerDomEvent(this.restoreControls, "click", () => this.showControls());
    this.updateFullscreen();
    const statusBar = this.doc.querySelector(".status-bar");
    if (statusBar) {
      const observer = new ResizeObserver(() => {
        const bar = statusBar.getBoundingClientRect();
        const barRow = actions.getBoundingClientRect();
        const intersects = bar.left < barRow.right && bar.right > barRow.left;
        const overlap = intersects ? Math.max(0, Math.min(bar.height, this.reader.getBoundingClientRect().bottom - bar.top)) : 0;
        this.footer.style.setProperty("--kf-status-overlap", `${overlap}px`);
      });
      observer.observe(statusBar);
      observer.observe(this.reader);
      listeners.register(() => observer.disconnect());
    }

    listeners.registerDomEvent(this.previous, "click", () => {
      if (this.previous.hasAttribute("data-directory")) this.studyMenu(this.previous, true);
      else this.navigate(-1);
    });
    listeners.registerDomEvent(this.next, "click", () => this.navigate(1));
    listeners.registerDomEvent(this.skip, "click", () => this.navigateNote(1));
    listeners.registerDomEvent(this.original, "click", () => this.openOriginal());
    listeners.registerDomEvent(this.body, "click", (event) => {
      this.openInternalLink(event);
      this.toggleControlsOnTap(event);
    });
    for (const event of ["pointerdown", "pointermove", "touchstart", "touchmove", "keydown"] as const) {
      listeners.registerDomEvent(this.reader, event, () => this.activity(), { passive: true });
    }
    // 滚动事件不冒泡，在捕获阶段监听每张卡片的滚动。
    listeners.registerDomEvent(this.body, "scroll", (event) => {
      if (event.target !== this.slide?.el) return;
      if (this.current && this.current.top !== this.slide.el.scrollTop) {
        this.current.top = this.slide.el.scrollTop;
        this.plugin.store.changed();
      }
      this.updateProgress();
      this.activity();
    }, { passive: true, capture: true });
    listeners.registerDomEvent(this.doc, "visibilitychange", () => this.syncVisibility());
    listeners.registerDomEvent(this.win, "focus", () => this.syncVisibility());
    listeners.registerDomEvent(this.win, "blur", () => this.syncVisibility(false));
    const timer = this.win.setInterval(() => {
      if (!this.reader.isConnected && !this.app.workspace.getLeavesOfType(VIEW_TYPE).includes(this.leaf)) {
        this.closeReader();
      } else {
        this.syncVisibility();
      }
    }, 1000);
    listeners.register(() => this.win.clearInterval(timer));
    this.bindGesture(listeners, this.body, false);
    this.bindGesture(listeners, handle, true);

    this.plugin.views.add(this);
    this.register(() => this.closeReader());
    this.refreshLibrary();
    this.plugin.syncFullscreen();
  }

  async onClose(): Promise<void> {
    this.closeReader();
  }

  private closeReader(): void {
    if (!this.opened) return;
    this.opened = false;
    this.resetCard();
    if (this.listeners) this.removeChild(this.listeners);
    this.listeners = undefined;
    this.plugin.views.delete(this);
    this.contentEl.empty();
    this.plugin.syncFullscreen();
  }

  focusReader(): void {
    this.reader?.focus({ preventScroll: true });
  }

  getFullscreenDocument(): Document | undefined {
    if (!this.opened || !this.reader.isConnected || !this.fullscreen || !this.isMobile()) return;
    return this.doc;
  }

  private isMobile(): boolean {
    return Platform.isMobile || this.doc.body.classList.contains("is-mobile");
  }

  private toggleFullscreen(): void {
    if (!this.isMobile()) return;
    this.fullscreen = !this.fullscreen;
    this.controlsHidden = false;
    this.updateFullscreen();
    this.plugin.syncFullscreen();
  }

  private updateFullscreen(): void {
    this.reader.toggleClass("knowledge-flow-is-fullscreen", this.fullscreen);
    this.reader.toggleClass("knowledge-flow-controls-hidden", this.controlsHidden);
    const label = this.fullscreen ? "退出全屏" : "全屏阅读";
    this.fullscreenButton.setAttribute("aria-label", label);
    this.fullscreenButton.title = label;
    setIcon(this.fullscreenButton.firstElementChild as HTMLElement, this.fullscreen ? "minimize-2" : "maximize-2");
    this.restoreControls.hidden = !this.controlsHidden;
  }

  private showControls(): void {
    this.controlsHidden = false;
    this.updateFullscreen();
    (this.slide?.pages ? this.directory : this.fullscreenButton).focus({ preventScroll: true });
  }

  private toggleControlsOnTap(event: MouseEvent): void {
    if (event.defaultPrevented || event.detail === 0 || !this.ready || !this.getFullscreenDocument()) return;
    const target = event.target;
    if (target instanceof this.doc.defaultView!.Element
      && target.closest(INTERACTIVE + ", pre, table, .callout-title")) return;
    if (this.doc.getSelection()?.isCollapsed === false) return;
    const bounds = this.body.getBoundingClientRect();
    const fromTop = event.clientY - bounds.top;
    if (fromTop < bounds.height * 0.2 || fromTop > bounds.height * 0.8) return;
    this.controlsHidden = !this.controlsHidden;
    this.updateFullscreen();
  }

  updateMode(): void {
    this.mode.value = this.plugin.store.mode;
    this.invalidateQueue();
  }

  /** 推荐条件（模式、权重、偏好、资料库）变化后重算预取的下一篇。 */
  invalidateQueue(): void {
    this.order.clearQueue();
    if (this.preloaded && this.preloaded.file !== this.slide?.file) this.dropPreload();
    else if (this.pending && this.pending.file !== this.slide?.file) this.dropPreload();
    this.preloadNext();
  }

  /** 拆卡设置改变后，从当前笔记第一张重新显示。 */
  reloadCards(): void {
    this.dropPreload();
    const file = this.note;
    if (!this.opened || !file || this.busy) return;
    void this.show(file, this.reasonValue, 0, 1, false, false);
  }

  private saveStudy(): void {
    this.plugin.flush();
    for (const view of this.plugin.views) view.updateStudy();
  }

  updateStudy(): void {
    const store = this.plugin.store;
    const p = this.current;
    const active = !!p && store.favorites.some(other => sameCard(p, other));
    this.star.setAttribute("aria-pressed", String(active));
    this.star.title = active ? "取消收藏" : "收藏当前卡片";
    this.star.setAttribute("aria-label", this.star.title);
    this.star.disabled = this.busy || !this.ready;
    this.hub.disabled = this.busy;
    this.exitReview.hidden = !this.queue;
    this.setButtonText(this.hub, this.queue ? "剩 " + this.queue.length : "学习");
    const stats = p && store.notes.get(p.path)?.stats;
    this.ratings.inert = this.busy || !this.ready;
    const now = Date.now();
    this.refreshRatingsAt = Math.min(now + 60_000, stats?.nextReviewAt && stats.nextReviewAt > now ? stats.nextReviewAt : Infinity);
    this.ratings.querySelectorAll("button").forEach(button => {
      const grade = button.dataset.grade as Grade;
      const { due } = previewGrade(stats, grade, now, store.retention);
      const label = intervalLabel(due, now);
      button.querySelector<HTMLElement>(".kf-interval")!.setText(label);
      button.setAttribute("aria-pressed", String(stats?.grade === grade));
      button.setAttribute("aria-label", grades[grade] + "，" + label + "后复习");
      button.title = "整篇自评 · " + grades[grade] + " · 下次复习 " + new Date(due).toLocaleString();
    });
  }

  private openStudy(): void {
    if (!this.opened || this.busy) return;
    this.settle();
    new StudyModal(this.app, this.plugin.store, this.filtered, (file, p) => {
      this.queue = undefined;
      this.jump(file, p);
    }, files => {
      this.queue = files.filter(file => this.eligible(file));
      if (this.queue.length) this.jump(this.queue[0]!);
      else this.queue = undefined;
    }, () => this.saveStudy()).open();
  }

  private jump(file: TFile, p?: Position): void {
    if (!this.opened || this.busy || !this.eligible(file)) return;
    this.order.select(file);
    this.dropPreload();
    void this.show(file, this.queue ? "review" : "direct", p?.index ?? 0, 1, this.note !== file, false, 0, p);
  }

  private rate(grade: Grade): void {
    const file = this.note;
    if (!this.ready || !file || this.busy || !this.eligible(file)) return;
    const stats = this.plugin.store.record(file.path).stats;
    gradeNote(stats, grade, Date.now(), this.plugin.store.retention);
    this.plugin.store.changed();
    this.saveStudy();
    for (const view of this.plugin.views) view.invalidateQueue();
    new Notice("整篇 · " + grades[grade] + "，下次复习 " + new Date(stats.nextReviewAt!).toLocaleString(), 2000);
    if (this.queue) this.nextReview();
  }

  private nextReview(): void {
    if (!this.queue) return;
    this.queue.shift();
    while (this.queue.length && !this.eligible(this.queue[0]!)) this.queue.shift();
    if (this.queue.length) this.jump(this.queue[0]!);
    else {
      this.queue = undefined;
      this.updateButtons();
      this.preloadNext();
      this.openStudy();
    }
  }

  updatePreference(): void {
    const preference = this.note ? this.plugin.store.notes.get(this.note.path)?.stats.preference ?? "normal" : "normal";
    this.feedback.disabled = !this.ready;
    this.feedback.dataset.preference = preference;
    setIcon(this.feedbackIcon, FEEDBACK[preference].icon);
    const label = preference === "normal" ? "推荐反馈" : `推荐反馈（${FEEDBACK[preference].label}）`;
    this.feedback.title = label;
    this.feedback.setAttribute("aria-label", label);
  }

  private studyMenu(anchor: HTMLElement, contents: boolean): void {
    const slide = this.slide;
    if (!slide || (!slide.pages && !slide.management) || !this.ready || this.busy) return;
    this.feedbackMenu?.hide();
    const menu = this.feedbackMenu = new Menu().setUseNativeMenu(false);
    if (contents) {
      const recalling = slide.pages?.[slide.index]?.kind === "recall";
      const titles = slide.cards.map((card, index) => {
        const page = slide.pages?.[index];
        if (recalling) {
          if (page?.kind === "compare") return "表达辨析";
          if (!page || /[a-z]/i.test(page.title)) return "第 " + (index + 1) + " 页";
        }
        return page?.title ?? card.section;
      });
      titles.forEach((heading, index) => {
        const title = heading ?? String(index + 1);
        menu.addItem(item => item.setTitle(title.replaceAll("`", "")).setChecked(index === slide.index)
          .onClick(() => {
            if (this.slide !== slide || this.busy || index === slide.index) return;
            void this.show(slide.file, this.reasonValue, index, index < slide.index ? -1 : 1, false);
          }));
      });
    } else {
      menu.addItem(item => item.setTitle(slide.path.textContent + " · " + REASON_LABELS[this.reasonValue]).setDisabled(true));
      menu.addItem(item => item.setTitle("跳过本篇").setIcon("chevrons-right").onClick(() => this.navigateNote(1)));
      menu.addItem(item => item.setTitle("资料库").setIcon("folder-open").onClick(() => this.plugin.configureLibrary()));
      if (this.isMobile()) menu.addItem(item => item.setTitle(this.fullscreenButton.title)
        .setIcon(this.fullscreen ? "minimize-2" : "maximize-2").onClick(() => this.toggleFullscreen()));
      menu.addSeparator();
      for (const mode of ["random", "related", "mixed"] as const) {
        menu.addItem(item => item.setTitle(this.mode.querySelector(`option[value="${mode}"]`)!.textContent!)
          .setChecked(this.plugin.store.mode === mode).onClick(() => this.plugin.setMode(mode)));
      }
      menu.addSeparator();
      this.addFeedbackItems(menu, slide.file);
    }
    menu.onHide(() => { if (this.feedbackMenu === menu) this.feedbackMenu = undefined; });
    const bounds = anchor.getBoundingClientRect();
    menu.showAtPosition({ x: bounds.left, y: bounds.bottom }, this.doc);
  }

  private addFeedbackItems(menu: Menu, file: TFile): void {
    const current = this.plugin.store.notes.get(file.path)?.stats.preference ?? "normal";
    for (const preference of ["normal", "important", "less"] as const) {
      menu.addItem((item) => item.setTitle(FEEDBACK[preference].label).setIcon(FEEDBACK[preference].icon).setChecked(preference === current)
        .onClick(() => {
          if (this.note === file && this.ready) this.plugin.setPreference(file, preference);
        }));
    }
  }

  private showFeedback(): void {
    const file = this.note;
    if (!file || !this.ready) return;
    this.feedbackMenu?.hide();
    const menu = this.feedbackMenu = new Menu().setUseNativeMenu(false);
    this.addFeedbackItems(menu, file);
    menu.onHide(() => {
      if (this.feedbackMenu === menu) this.feedbackMenu = undefined;
      this.feedback.setAttribute("aria-expanded", "false");
    });
    const bounds = this.feedback.getBoundingClientRect();
    this.feedback.setAttribute("aria-expanded", "true");
    menu.showAtPosition({ x: bounds.right, y: bounds.bottom + 4, width: bounds.width }, this.doc);
  }

  private eligible(file: TFile): boolean {
    return this.filtered.has(file) && this.plugin.isEligible(file);
  }

  private refreshTopics(): void {
    const files = this.plugin.library();
    const groups = [...files].flatMap(file => groupOf(file.path) ?? []);
    const topics = [...new Set(groups.filter(g => g.kind).map(g => g.topic))].sort();
    this.topic.parentElement!.hidden = !topics.length;
    const previous = this.topic.value;
    this.topic.empty();
    this.topic.createEl("option", { value: "", text: "全部资料" });
    if (topics.length) this.topic.createEl("option", { value: "*", text: "全部管理" });
    for (const topic of topics) this.topic.createEl("option", { value: topic, text: topic });
    if (groups.some(g => !g.kind)) this.topic.createEl("option", { value: "英语", text: "英语" });
    const root = topicRoot(this.plugin.store.folders);
    if (root && this.app.vault.getFolderByPath(root)) {
      this.topic.createEl("option", { value: "+", text: "＋ 添加其余主题到资料库" });
    }
    this.topic.value = Array.from(this.topic.options).some(o => o.value === previous) ? previous : "";
    const chosen = this.topic.value;
    const kinds = new Set(groups.filter(g => chosen === "*" || g.topic === chosen).map(g => g.kind));
    const kind = this.kind.value;
    this.kind.hidden = chosen === "英语" || (!chosen && groups.length !== files.size);
    if (!chosen && !this.kind.hidden) {
      for (const group of groups) if (group.kind) kinds.add(group.kind);
    }
    this.kind.empty();
    this.kind.createEl("option", { value: "", text: "全部卡型" });
    for (const name of ["体系主卡", "工具卡"]) {
      if (kinds.has(name)) this.kind.createEl("option", { value: name, text: name });
    }
    this.kind.value = kinds.has(kind) ? kind : "";
    this.filtered = topicLibrary(files, chosen || (this.kind.value ? "*" : ""), this.kind.value);
    this.setButtonText(this.picker, "选篇 " + this.filtered.size);
  }

  refreshLibrary(): void {
    if (!this.opened) return;
    this.refreshTopics();
    const files = this.filtered;
    if (this.queue) {
      if (!this.note || !files.has(this.note)) this.queue = undefined;
      else this.queue = this.queue.filter(file => files.has(file));
    }
    this.order.clearQueue();
    if (this.preloaded && (this.preloaded.file !== this.slide?.file || !this.eligible(this.preloaded.file))) {
      this.dropPreload();
    } else if (this.pending && (this.pending.file !== this.slide?.file || !this.eligible(this.pending.file))) {
      this.dropPreload();
    }
    if (!files.size) {
      this.resetCard();
      const hasFolders = this.plugin.store.folders.length > 0;
      const status = this.showStatus("book-open", hasFolders ? "资料库里还没有笔记" : "选择一个资料库",
        hasFolders ? "可添加其他包含 Markdown 笔记的文件夹。" : "添加一个或多个笔记文件夹，开始阅读。");
      const choose = status.createEl("button", { text: "选择资料库", cls: "mod-cta" });
      choose.onclick = () => this.plugin.configureLibrary();
    } else if (!this.note || !this.eligible(this.note)) {
      this.resetCard();
      const last = this.resume ? this.plugin.store.history[0] : undefined;
      this.resume = false;
      const file = last && this.app.vault.getFileByPath(last.path);
      if (file && this.eligible(file)) this.jump(file, last);
      else this.navigateNote(1);
    } else {
      if (this.current) this.current.path = this.note.path;
      this.updatePath(this.note);
      this.preloadNext();
    }
    this.updateButtons();
  }

  syncVisibility(allow = true): void {
    if (!this.opened || !this.ready || !this.note) return;
    const mono = this.win.performance.now();
    const wall = Date.now();
    const visible = allow && this.doc.visibilityState === "visible" && this.doc.hasFocus()
      && this.reader.getClientRects().length > 0 && !this.doc.activeElement?.closest(".modal-container");
    if (visible && this.eligible(this.note)) {
      if (wall >= this.refreshRatingsAt) this.updateStudy();
      if (this.current && this.plugin.store.history[0] !== this.current) this.plugin.store.visit(this.current);
      if (!this.session) {
        this.order.markShown(this.note);
        this.session = new ReadingSession(this.plugin.store.record(this.note.path), mono, wall,
          () => this.plugin.store.changed());
      }
      this.session.resume(mono);
      this.session.tick(mono, wall);
      this.tracking = true;
    } else {
      this.settle();
    }
  }

  settle(): void {
    if (!this.tracking) return;
    this.session?.pause(this.win.performance.now(), Date.now());
    this.tracking = false;
    this.plugin.flush();
  }

  private activity(): void {
    this.syncVisibility();
    if (this.tracking) this.session?.activity(this.win.performance.now(), Date.now());
  }

  /** 结束当前笔记的阅读会话；同一篇笔记内换卡片不会调用。 */
  private endSession(): void {
    this.settle();
    this.session = undefined;
    this.ready = false;
  }

  private finishTransition(): void {
    this.activeTransition?.finish();
  }

  private resetCard(): void {
    this.current = undefined;
    this.generation++;
    this.finishTransition();
    this.endSession();
    this.note = undefined;
    this.busy = false;
    this.dropPreload();
    if (this.slide) this.disposeSlide(this.slide);
    this.slide = undefined;
    this.body.empty();
    this.feedbackMenu?.hide();
    this.progress.hidden = true;
    this.updatePreference();
  }

  /** 在当前笔记内切换卡片，到头后进入相邻笔记。 */
  private navigate(direction: -1 | 1, startOffset = 0): void {
    if (this.busy || !this.opened) return;
    const slide = this.slide;
    if (slide && this.note === slide.file && this.eligible(slide.file)) {
      const index = slide.index + direction;
      if (index >= 0 && index < slide.cards.length) {
        void this.show(slide.file, this.reasonValue, index, direction, false, true, startOffset);
        return;
      }
    }
    this.navigateNote(direction, startOffset);
  }

  /** 直接切换到相邻笔记。返回上一篇时回到离开时的那张卡片。 */
  private navigateNote(direction: -1 | 1, startOffset = 0): void {
    if (this.busy || !this.opened) return;
    if (this.queue) {
      if (direction === 1) this.nextReview();
      return;
    }
    const next = this.order.move(direction, this.filtered, this.recommender());
    if (!next) return;
    const index = direction === -1 ? this.lastIndex.get(next) ?? 0 : 0;
    void this.show(next, this.order.reason, index, direction, true, true, startOffset);
  }

  private recommender() {
    return this.plugin.store.mode !== "random"
      ? (context: Parameters<KnowledgeFlowPlugin["recommend"]>[0]) => this.plugin.recommend(context)
      : undefined;
  }

  private async show(
    file: TFile,
    reason: RecommendationReason,
    index: number,
    direction: -1 | 1,
    newNote: boolean,
    animate = true,
    startOffset = 0,
    restore?: Position,
  ): Promise<void> {
    const ticket = ++this.generation;
    this.feedbackMenu?.hide();
    if (newNote) this.endSession();
    let slide = this.takePreloaded(file, index);
    try {
      if (!slide) {
        this.busy = true;
        this.updateButtons();
        slide = await this.claimPending(file, index);
        if (!slide) {
          if (!this.slide) {
            this.body.empty();
            this.showStatus("book-open", "正在读取…");
          }
          slide = await this.prepare(file, index, restore);
        }
      }
      if (ticket !== this.generation) {
        this.disposeSlide(slide);
        return;
      }
      if (!this.eligible(file)) {
        this.disposeSlide(slide);
        this.busy = false;
        this.refreshLibrary();
        return;
      }
      this.busy = false;
      this.finishTransition();
      this.note = file;
      this.reasonValue = reason;
      this.setReason(slide, reason);
      this.lastIndex.set(file, slide.index);
      const previous = this.slide;
      this.slide = slide;
      syncRecallAnswer(slide.article, slide.pages?.[slide.index]);
      this.current = position(file.path, slide.cards, slide.index);
      this.updatePath(file);
      this.transition(previous, slide, animate ? direction : 0, startOffset);
      if (restore && sameCard(this.current, restore)) {
        slide.el.scrollTop = restore.top;
        this.current.top = slide.el.scrollTop;
      }
      this.ready = true;
      this.updatePreference();
      this.updateButtons();
      this.updateProgress();
      const observer = new ResizeObserver(() => this.updateProgress());
      observer.observe(slide.el);
      observer.observe(slide.article);
      slide.component.register(() => observer.disconnect());
      this.syncVisibility();
      this.activity();
      this.preloadNext();
    } catch (error) {
      if (ticket !== this.generation) return;
      if (slide && slide !== this.slide) this.disposeSlide(slide);
      console.error("Knowledge Flow：无法渲染笔记", error);
      this.finishTransition();
      if (this.slide) this.disposeSlide(this.slide);
      this.slide = undefined;
      this.note = file;
      this.busy = false;
      this.body.empty();
      this.showStatus("file-warning", "无法读取这篇笔记", "可打开原文查看，或者跳到下一篇。");
      this.updateButtons();
    }
  }

  private async cardsFor(file: TFile): Promise<readonly Card[]> {
    const split = this.plugin.store.splitCards;
    const cached = this.cardCache.get(file);
    if (cached && cached.mtime === file.stat.mtime && cached.split === split) return cached.cards;
    const markdown = await this.app.vault.cachedRead(file);
    let cards: Card[] = split ? splitCards(markdown, file.basename) : [];
    if (!cards.length) cards = [{ kind: "note", markdown }];
    if (this.cardCache.size >= 24) this.cardCache.delete(this.cardCache.keys().next().value!);
    this.cardCache.set(file, { mtime: file.stat.mtime, split, cards });
    return cards;
  }

  /** 在文档外渲染一张卡片，完成后再放入阅读页。 */
  private async prepare(file: TFile, requested: number, restore?: Position): Promise<Slide> {
    const mtime = file.stat.mtime;
    const split = this.plugin.store.splitCards;
    const cards = await this.cardsFor(file);
    const index = restore ? locate(cards, restore) : Math.max(0, Math.min(cards.length - 1, requested));
    const card = cards[index]!;
    const el = this.doc.createElement("div");
    el.className = "knowledge-flow-slide";
    const article = el.createEl("article", { cls: "knowledge-flow-note" });
    const isCard = cards.length > 1;
    article.toggleClass("knowledge-flow-card", isCard);
    article.dataset.kind = card.kind;

    if (isCard) {
      const segments = article.createDiv({ cls: "knowledge-flow-segments", attr: { "aria-hidden": "true" } });
      if (cards.length <= MAX_SEGMENTS) {
        cards.forEach((_, i) => segments.createSpan({ attr: i <= index ? { "data-active": "" } : {} }));
      } else {
        segments.addClass("is-continuous");
        const fill = segments.createSpan({ cls: "knowledge-flow-segments-fill", attr: { "data-active": "" } });
        fill.style.inlineSize = `${((index + 1) / cards.length) * 100}%`;
      }
    }
    const metadata = article.createDiv({ cls: "knowledge-flow-metadata" });
    const path = metadata.createSpan({ cls: "knowledge-flow-path" });
    const reason = metadata.createSpan({ cls: "knowledge-flow-reason" });
    if (isCard) metadata.createSpan({ cls: "knowledge-flow-count", text: `${index + 1} / ${cards.length}` });

    const component = new Component();
    const slide: Slide = { file, mtime, split, index, cards, el, article, path, reason, component };
    this.addChild(component);
    try {
      const tags = parseFrontMatterTags(this.app.metadataCache.getFileCache(file)?.frontmatter ?? null);
      // 同步后标签缓存可能尚未建立，主动回忆标记本身足以识别七页卡。
      const tagged = tags?.includes("#english/card") ?? false;
      const recall = isCard && startsWithRecall(cards, tagged);
      if (isCard && (recall || tagged)) {
        if (!this.pageCache.has(cards)) this.pageCache.set(cards, englishPages(cards) ?? null);
        slide.pages = this.pageCache.get(cards) ?? undefined;
        if (recall && index === 0 && !slide.pages) slide.pages = [recallPreview(card)];
        const page = slide.pages?.[index];
        if (page) {
          if (page.kind === "recall") metadata.remove();
          await renderEnglishPage(this.app, file, page, article, component);
          return slide;
        }
      }
      const template = split && tags?.length && parseTemplates(this.plugin.store.templates).find(t => tags.includes("#" + t.tag));
      if (template) {
        const qa = withAnswer(card, template.marker);
        if (qa.answer) {
          article.createDiv({cls:"kf-caption", text:template.label + " · " + file.basename});
          await MarkdownRenderer.render(this.app, qa.markdown, article.createDiv({cls:"markdown-rendered"}), file.path, component);
          const details = article.createEl("details", {cls:"kf-answer"});
          details.createEl("summary", {text:template.reveal});
          await MarkdownRenderer.render(this.app, qa.answer, details.createDiv({cls:"markdown-rendered"}), file.path, component);
          return slide;
        }
      }
      const content = this.doc.createElement("div");
      content.className = "markdown-rendered";
      await MarkdownRenderer.render(this.app, card.markdown, content, file.path, component);
      if (isCard && groupOf(file.path)?.kind) {
        slide.management = true;
        article.addClass("kf-management-note");
        article.dataset.page = String(index + 1);
        const title = studyTitle(file.basename);
        article.createEl("h1", { cls: "knowledge-flow-title", text: title });
        const intro = content.querySelector("p");
        if (intro?.textContent?.trim() === title) intro.remove();
        article.append(content);
        return slide;
      }
      for (const table of Array.from(content.querySelectorAll("table"))) {
        if (table.closest(".table-wrapper, .el-table")) continue;
        const wrapper = this.doc.createElement("div");
        wrapper.className = "knowledge-flow-table";
        table.before(wrapper);
        wrapper.append(table);
      }
      if (index === 0) {
        const first = content.firstElementChild;
        if (first?.tagName === "H1" && first.textContent?.trim() === file.basename) {
          first.classList.add("knowledge-flow-title");
        } else {
          article.createEl("h1", { cls: "knowledge-flow-title", text: file.basename });
        }
      } else {
        const source = card.kind !== "section" && card.section && card.section !== file.basename
          ? `${file.basename} › ${card.section}`
          : file.basename;
        article.createDiv({ cls: "knowledge-flow-card-source", text: source, attr: { title: file.path } });
      }
      article.append(content);
    } catch (error) {
      this.removeChild(component);
      throw error;
    }
    return slide;
  }

  private setReason(slide: Slide, reason: RecommendationReason): void {
    slide.reason.setText(REASON_LABELS[reason]);
    slide.reason.dataset.reason = reason;
  }

  private takePreloaded(file: TFile, index: number): Slide | undefined {
    const slide = this.preloaded;
    this.preloaded = undefined;
    if (slide && slide.file === file && slide.index === index && slide.mtime === file.stat.mtime
      && slide.split === this.plugin.store.splitCards) return slide;
    if (slide) this.disposeSlide(slide);
    return;
  }

  /** 正在预加载的就是要显示的卡片时，直接等待它完成。 */
  private async claimPending(file: TFile, index: number): Promise<Slide | undefined> {
    const pending = this.pending;
    if (!pending || pending.file !== file || pending.index !== index) return;
    pending.claimed = true;
    this.pending = undefined;
    const slide = await pending.promise;
    if (slide && slide.mtime === file.stat.mtime && slide.split === this.plugin.store.splitCards) return slide;
    if (slide) this.disposeSlide(slide);
    return;
  }

  private dropPreload(): void {
    if (this.preloaded) this.disposeSlide(this.preloaded);
    this.preloaded = undefined;
    const pending = this.pending;
    this.pending = undefined;
    if (pending) {
      pending.claimed = true;
      void pending.promise.then((slide) => slide && this.disposeSlide(slide));
    }
  }

  /** 预渲染下一张：同一篇的下一张卡片，或下一篇笔记的第一张。 */
  private preloadNext(): void {
    const slide = this.slide;
    if (!this.opened || !slide || this.busy) return;
    let target: Pick<Recommendation<TFile>, "item"> & { index: number };
    if (slide.index + 1 < slide.cards.length) {
      target = { item: slide.file, index: slide.index + 1 };
    } else {
      if (this.queue) return;
      const upcoming = this.order.peek(this.filtered, this.recommender());
      if (!upcoming) return;
      target = { item: upcoming.item, index: 0 };
    }
    const existing = this.preloaded;
    if (existing && existing.file === target.item && existing.index === target.index
      && existing.mtime === target.item.stat.mtime && existing.split === this.plugin.store.splitCards) return;
    if (this.pending?.file === target.item && this.pending.index === target.index) return;
    this.dropPreload();
    const pending: NonNullable<KnowledgeFlowView["pending"]> = {
      file: target.item, index: target.index, claimed: false, promise: Promise.resolve(undefined),
    };
    pending.promise = this.prepare(target.item, target.index).then((prepared) => {
      if (pending.claimed) return prepared;
      if (this.pending === pending) this.pending = undefined;
      if (!this.opened) {
        this.disposeSlide(prepared);
        return;
      }
      if (this.preloaded) this.disposeSlide(this.preloaded);
      this.preloaded = prepared;
      return prepared;
    }, (error: unknown) => {
      if (this.pending === pending) this.pending = undefined;
      console.debug("Knowledge Flow：预加载失败", error);
      return undefined;
    });
    this.pending = pending;
  }

  private disposeSlide(slide: Slide): void {
    slide.el.remove();
    this.removeChild(slide.component);
  }

  /** 新卡片从滑动方向进入，旧卡片同时移出；再次翻页时可即时打断。 */
  private transition(previous: Slide | undefined, next: Slide, direction: -1 | 0 | 1, startOffset = 0): void {
    for (const child of Array.from(this.body.children)) {
      if (child !== previous?.el) child.remove();
    }
    this.body.append(next.el);
    next.el.scrollTop = 0;
    const reduced = this.win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!previous || direction === 0 || reduced || typeof next.el.animate !== "function") {
      if (previous) {
        previous.el.style.transform = "";
        this.disposeSlide(previous);
      }
      return;
    }
    const offset = direction * 100;
    const incomingStart = startOffset
      ? `calc(${offset}% ${startOffset > 0 ? "+" : "-"} ${Math.abs(startOffset).toFixed(1)}px)`
      : `${offset}%`;
    const outgoingStart = startOffset ? `${startOffset.toFixed(1)}px` : "0px";
    previous.el.style.transform = "";
    previous.el.addClass("is-outgoing");
    previous.el.setAttribute("aria-hidden", "true");
    this.body.addClass("is-transitioning");
    const incoming = next.el.animate(
      [{ transform: `translate3d(0, ${incomingStart}, 0)` }, { transform: "translate3d(0, 0, 0)" }],
      TRANSITION,
    );
    const outgoing = previous.el.animate(
      [
        { transform: `translate3d(0, ${outgoingStart}, 0)`, opacity: 1 },
        { transform: `translate3d(0, ${-offset * 0.35}%, 0)`, opacity: 0.2 },
      ],
      TRANSITION,
    );
    let settled = false;
    let fallback: number | undefined;
    const handle = {
      finish: () => {
        if (settled) return;
        settled = true;
        if (fallback !== undefined) this.win.clearTimeout(fallback);
        if (this.activeTransition === handle) this.activeTransition = undefined;
        incoming.cancel();
        outgoing.cancel();
        this.body.removeClass("is-transitioning");
        this.disposeSlide(previous);
      },
    };
    this.activeTransition = handle;
    // 窗口被遮挡时动画帧可能被节流，兜底清理旧卡片避免停留在过渡态。
    fallback = this.win.setTimeout(handle.finish, TRANSITION.duration + 120);
    void Promise.all([incoming.finished, outgoing.finished]).then(handle.finish, handle.finish);
  }

  private springBack(slide: Slide, offset: number): void {
    slide.el.style.transform = "";
    const reduced = this.win.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (!offset || reduced || typeof slide.el.animate !== "function") return;
    slide.el.animate(
      [{ transform: `translate3d(0, ${offset.toFixed(1)}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
      SPRING_BACK,
    );
  }

  private updateButtons(): void {
    this.updateStudy();
    const files = this.filtered;
    const slide = this.slide && this.note === this.slide.file ? this.slide : undefined;
    const hasPreviousCard = !!slide && slide.index > 0;
    const hasNextCard = !!slide && slide.index + 1 < slide.cards.length;
    const english = !!slide?.pages;
    const management = !!slide?.management;
    this.reader.toggleClass("kf-management", management);
    this.picker.disabled = this.busy || !files.size;
    this.reader.toggleClass("kf-english", english);
    this.studyBar.inert = this.busy;
    this.directory.disabled = this.busy;
    if (slide && (english || management)) {
      const count = String(slide.index + 1).padStart(2, "0") + " / " + String(slide.cards.length).padStart(2, "0");
      this.directory.setText(count);
      this.directory.setAttribute("aria-label", "卡片目录 " + count);
    }
    const first = !hasPreviousCard && (!!this.queue || !this.order.canGoBack(files));
    this.previous.toggleAttribute("data-directory", english && first);
    this.previous.disabled = this.busy || (first && !english);
    this.next.disabled = this.busy || files.size === 0;
    this.skip.disabled = this.busy || !hasNextCard;
    this.original.disabled = this.busy || !this.note || !this.eligible(this.note);
    this.setButtonText(this.previous, hasPreviousCard ? "上一张" : english && first ? "目录" : "上一篇");
    const kind = slide?.pages?.[slide.index]?.kind;
    const quiz = kind === "quiz" || (management && slide?.index === 4 && hasNextCard);
    this.setButtonText(this.next, kind === "recall" ? "看答案" : quiz ? "核对答案" : hasNextCard ? "下一张" : this.queue ? "跳过" : "下一篇");
    const forward = hasNextCard ? "上滑下一张" : this.queue ? "上滑跳过" : "上滑下一篇";
    const back = hasPreviousCard ? " · 下滑上一张" : first ? "" : " · 下滑上一篇";
    this.handle.setText(forward + back);
    this.footer.hidden = files.size === 0;
    this.body.setAttribute("aria-busy", String(this.busy));
  }

  private setButtonText(button: HTMLButtonElement, text: string): void {
    const label = button.querySelector(".knowledge-flow-button-text");
    if (label && label.textContent !== text) label.textContent = text;
    button.setAttribute("aria-label", text);
    button.title = text;
  }

  private updatePath(file: TFile): void {
    const path = this.slide?.path;
    if (!path) return;
    if (this.slide?.pages?.[this.slide.index]?.kind === "recall") {
      path.setText("英语口语");
      return;
    }
    const group = groupOf(file.path);
    path.setText(group?.kind ? group.topic + "  /  " + group.kind :
      file.parent && !file.parent.isRoot() ? file.parent.path : "Vault 根目录");
    path.title = file.path;
  }

  private updateProgress(): void {
    const scroller = this.scroller;
    const distance = scroller.scrollHeight - scroller.clientHeight;
    this.progress.hidden = !this.ready || !this.slide || distance <= 2;
    if (!this.progress.hidden) {
      this.progress.value = Math.min(100, Math.max(0, 100 * scroller.scrollTop / distance));
    }
  }

  private showStatus(icon: string, title: string, description?: string): HTMLElement {
    const status = this.body.createDiv({ cls: "knowledge-flow-status" });
    const mark = status.createDiv({ cls: "knowledge-flow-status-icon", attr: { "aria-hidden": "true" } });
    setIcon(mark, icon);
    status.createEl("p", { cls: "knowledge-flow-status-title", text: title, attr: { role: "status" } });
    if (description) status.createEl("p", { text: description });
    return status;
  }

  private openOriginal(): void {
    const file = this.note;
    if (!file || !this.eligible(file)) return;
    void this.app.workspace.getLeaf("tab").openFile(file).catch(() => new Notice("无法打开原文"));
  }

  private openInternalLink(event: MouseEvent): void {
    const target = event.target;
    const link = target instanceof this.doc.defaultView!.Element
      ? target.closest<HTMLAnchorElement>("a.internal-link")
      : null;
    const href = link?.getAttribute("data-href");
    if (!href || !this.note) return;
    event.preventDefault();
    event.stopPropagation();
    void this.app.workspace.openLinkText(href, this.note.path, "tab")
      .catch(() => new Notice("无法打开笔记链接"));
  }

  private onArrow(event: KeyboardEvent, direction: -1 | 1, wholeNote: boolean): boolean {
    if (!this.opened || this.busy || event.isComposing) return true;
    const target = event.target;
    if (target instanceof this.doc.defaultView!.Element && target.closest(INTERACTIVE)
      && !target.closest(".knowledge-flow-actions button")) return true;
    if (wholeNote) {
      if (direction === 1 ? this.next.disabled : !this.order.canGoBack(this.filtered)) return true;
      this.navigateNote(direction);
      return false;
    }
    if (direction === -1 ? !this.canNavigateBack : this.next.disabled) return true;
    this.navigate(direction);
    return false;
  }

  private get canNavigateBack(): boolean {
    return !this.previous.disabled && !this.previous.hasAttribute("data-directory");
  }

  private bindGesture(listeners: Component, element: HTMLElement, handle: boolean): void {
    let gesture: Gesture | undefined;
    listeners.registerDomEvent(element, "touchstart", (event) => {
      const target = event.target;
      const touch = event.touches[0];
      gesture = undefined;
      if (!touch || event.touches.length !== 1 || this.busy) return;
      if (target instanceof this.doc.defaultView!.Element
        && target.closest(INTERACTIVE + ", pre, table")) return;
      const scroller = this.scroller;
      gesture = {
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        atTop: handle || scroller.scrollTop <= 2,
        atBottom: handle || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2,
        maxHorizontal: 0,
        generation: this.generation,
        dragging: false,
        offset: 0,
      };
    }, { passive: true });
    listeners.registerDomEvent(element, "touchmove", (event) => {
      const touch = event.touches[0];
      if (!gesture || !touch) return;
      if (event.touches.length !== 1) {
        if (gesture.dragging && this.slide) this.springBack(this.slide, gesture.offset);
        gesture = undefined;
        return;
      }
      gesture.maxHorizontal = Math.max(gesture.maxHorizontal, Math.abs(touch.clientX - gesture.x));
      const dy = touch.clientY - gesture.y;
      const atEdge = dy < 0 ? gesture.atBottom : gesture.atTop;
      if (gesture.dragging || (atEdge && Math.abs(dy) > Math.max(12, gesture.maxHorizontal * 1.4))) {
        if (event.cancelable) event.preventDefault();
        if (this.slide && !this.activeTransition) {
          const canMove = dy < 0
            ? (!this.next.disabled && gesture.atBottom)
            : (this.canNavigateBack && gesture.atTop);
          const offset = canMove
            ? Math.max(-140, Math.min(140, dy * 0.45))
            : Math.sign(dy) * Math.min(36, Math.abs(dy) * 0.15);
          gesture.dragging = true;
          gesture.offset = offset;
          this.slide.el.style.transform = `translate3d(0, ${offset.toFixed(1)}px, 0)`;
        }
      }
    }, { passive: false });
    listeners.registerDomEvent(element, "touchcancel", () => {
      if (gesture?.dragging && this.slide) this.springBack(this.slide, gesture.offset);
      gesture = undefined;
    });
    listeners.registerDomEvent(element, "touchend", (event) => {
      const start = gesture;
      gesture = undefined;
      if (!start || start.generation !== this.generation) return;
      const touch = Array.from(event.changedTouches).find(({ identifier }) => identifier === start.id);
      if (!touch) {
        if (start.dragging && this.slide) this.springBack(this.slide, start.offset);
        return;
      }
      const dx = Math.max(start.maxHorizontal, Math.abs(touch.clientX - start.x));
      const direction = swipeDirection(dx, touch.clientY - start.y, start.atTop, start.atBottom);
      const canMove = direction === 1 ? !this.next.disabled : direction === -1 ? this.canNavigateBack : false;
      if (direction && canMove) {
        this.navigate(direction, start.dragging ? start.offset : 0);
      } else if (start.dragging && this.slide) {
        this.springBack(this.slide, start.offset);
      }
    }, { passive: true });
  }
}
