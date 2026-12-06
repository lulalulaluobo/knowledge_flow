import { Component, ItemView, MarkdownRenderer, Menu, Notice, Platform, Scope, setIcon, type TFile, type WorkspaceLeaf } from "obsidian";
import type KnowledgeFlowPlugin from "./main.ts";
import type { NotePreference } from "./preferences.ts";
import { ReadingOrder, swipeDirection } from "./reading-order.ts";
import type { RecommendationReason } from "./recommender.ts";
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

function readerButton(parent: HTMLElement, label: string, icon: string, text?: string): HTMLButtonElement {
  const button = parent.createEl("button", {
    cls: "knowledge-flow-button",
    attr: { type: "button", "aria-label": label, title: label },
  });
  setIcon(button.createSpan({ cls: "knowledge-flow-button-icon", attr: { "aria-hidden": "true" } }), icon);
  if (text) button.createSpan({ text });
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
}

export class KnowledgeFlowView extends ItemView {
  private readonly order = new ReadingOrder<TFile>();
  private reader!: HTMLElement;
  private body!: HTMLElement;
  private metadata!: HTMLElement;
  private path!: HTMLElement;
  private reason!: HTMLElement;
  private mode!: HTMLSelectElement;
  private feedback!: HTMLButtonElement;
  private feedbackIcon!: HTMLElement;
  private fullscreenButton!: HTMLButtonElement;
  private restoreControls!: HTMLButtonElement;
  private feedbackMenu?: Menu;
  private progress!: HTMLProgressElement;
  private footer!: HTMLElement;
  private previous!: HTMLButtonElement;
  private next!: HTMLButtonElement;
  private original!: HTMLButtonElement;
  private note?: TFile;
  private component?: Component;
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
    this.scope.register([], "ArrowLeft", (event) => this.onArrow(event, -1));
    this.scope.register([], "ArrowRight", (event) => this.onArrow(event, 1));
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
    this.progress = header.createEl("progress", {
      cls: "knowledge-flow-reading-progress",
      attr: { max: "100", "aria-label": "正文滚动进度" },
    });
    this.progress.hidden = true;

    this.metadata = this.doc.createElement("div");
    this.metadata.addClass("knowledge-flow-metadata");
    this.path = this.metadata.createSpan({ cls: "knowledge-flow-path" });
    this.reason = this.metadata.createSpan({ cls: "knowledge-flow-reason" });

    this.body = this.reader.createDiv({ cls: "knowledge-flow-body" });
    this.footer = this.reader.createEl("footer", { cls: "knowledge-flow-footer" });
    const footerInner = this.footer.createDiv({ cls: "knowledge-flow-footer-inner" });
    const actions = footerInner.createDiv({ cls: "knowledge-flow-actions" });
    this.previous = readerButton(actions, "上一篇", "chevron-left", "上一篇");
    this.original = readerButton(actions, "打开原文", "external-link", "原文");
    this.next = readerButton(actions, "下一篇", "chevron-right", "下一篇");
    this.next.addClass("mod-cta", "knowledge-flow-next");
    const handle = footerInner.createDiv({ cls: "knowledge-flow-handle", text: "上滑下一篇 · 下滑上一篇" });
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

    listeners.registerDomEvent(this.previous, "click", () => this.navigate(-1));
    listeners.registerDomEvent(this.next, "click", () => this.navigate(1));
    listeners.registerDomEvent(this.original, "click", () => this.openOriginal());
    listeners.registerDomEvent(this.body, "click", (event) => {
      this.openInternalLink(event);
      this.toggleControlsOnTap(event);
    });
    for (const event of ["pointerdown", "pointermove", "touchstart", "touchmove", "keydown"] as const) {
      listeners.registerDomEvent(this.reader, event, () => this.activity(), { passive: true });
    }
    listeners.registerDomEvent(this.body, "scroll", () => {
      this.updateProgress();
      this.activity();
    }, { passive: true });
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
    this.fullscreenButton.focus({ preventScroll: true });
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

  private showFeedback(): void {
    const file = this.note;
    if (!file || !this.ready) return;
    const current = this.plugin.store.notes.get(file.path)?.stats.preference ?? "normal";
    this.feedbackMenu?.hide();
    const menu = this.feedbackMenu = new Menu().setUseNativeMenu(false);
    for (const preference of ["normal", "important", "less"] as const) {
      const { label, icon } = FEEDBACK[preference];
      menu.addItem((item) => item.setTitle(label).setIcon(icon).setChecked(preference === current)
        .onClick(() => {
          if (this.note === file && this.ready) this.plugin.setPreference(file, preference);
        }));
    }
    menu.onHide(() => {
      if (this.feedbackMenu === menu) this.feedbackMenu = undefined;
      this.feedback.setAttribute("aria-expanded", "false");
    });
    const bounds = this.feedback.getBoundingClientRect();
    this.feedback.setAttribute("aria-expanded", "true");
    menu.showAtPosition({ x: bounds.right, y: bounds.bottom + 4, width: bounds.width }, this.doc);
  }

  refreshLibrary(): void {
    if (!this.opened) return;
    const files = this.plugin.library();
    if (!files.size) {
      this.resetCard();
      const hasFolders = this.plugin.store.folders.length > 0;
      const status = this.showStatus("book-open", hasFolders ? "资料库里还没有笔记" : "选择一个资料库",
        hasFolders ? "可添加其他包含 Markdown 笔记的文件夹。" : "添加一个或多个笔记文件夹，开始阅读。");
      const choose = status.createEl("button", { text: "选择资料库", cls: "mod-cta" });
      choose.onclick = () => this.plugin.configureLibrary();
    } else if (!this.note || !this.plugin.isEligible(this.note)) {
      this.resetCard();
      this.navigate(1);
    } else {
      this.updatePath(this.note);
    }
    this.updateButtons();
  }

  syncVisibility(allow = true): void {
    if (!this.opened || !this.ready || !this.note) return;
    const mono = this.win.performance.now();
    const wall = Date.now();
    const visible = allow && this.doc.visibilityState === "visible" && this.doc.hasFocus()
      && this.reader.getClientRects().length > 0 && !this.doc.activeElement?.closest(".modal-container");
    if (visible && this.plugin.isEligible(this.note)) {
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

  private resetCard(): void {
    this.generation++;
    this.settle();
    this.session = undefined;
    this.note = undefined;
    this.ready = this.busy = false;
    if (this.component) this.removeChild(this.component);
    this.component = undefined;
    this.body.empty();
    this.body.scrollTop = 0;
    this.feedbackMenu?.hide();
    this.progress.hidden = true;
    this.updatePreference();
  }

  private navigate(direction: -1 | 1): void {
    if (this.busy || !this.opened) return;
    const next = this.order.move(direction, this.plugin.library(), this.plugin.store.mode !== "random"
      ? (context) => this.plugin.recommend(context)
      : undefined);
    if (next) void this.renderNote(next, this.order.reason);
  }

  private async renderNote(file: TFile, reason: RecommendationReason): Promise<void> {
    this.resetCard();
    const ticket = this.generation;
    const path = file.path;
    this.note = file;
    this.busy = true;
    this.updateButtons();
    this.showStatus("book-open", "正在读取…");

    try {
      const markdown = await this.app.vault.cachedRead(file);
      if (ticket !== this.generation) return;
      if (!this.plugin.isEligible(file)) {
        this.refreshLibrary();
        return;
      }
      if (file.path !== path) {
        void this.renderNote(file, reason);
        return;
      }

      const article = this.doc.createElement("article");
      article.classList.add("knowledge-flow-note");
      const content = article.createDiv({ cls: "markdown-rendered" });
      this.component = this.addChild(new Component());
      await MarkdownRenderer.render(this.app, markdown, content, path, this.component);
      if (ticket !== this.generation) return;
      if (!this.plugin.isEligible(file)) {
        this.refreshLibrary();
        return;
      }
      if (file.path !== path) {
        void this.renderNote(file, reason);
        return;
      }

      for (const table of Array.from(content.querySelectorAll("table"))) {
        if (table.closest(".table-wrapper, .el-table")) continue;
        const wrapper = this.doc.createElement("div");
        wrapper.className = "knowledge-flow-table";
        table.before(wrapper);
        wrapper.append(table);
      }
      const first = content.firstElementChild;
      if (first?.tagName === "H1" && first.textContent?.trim() === file.basename) {
        first.classList.add("knowledge-flow-title");
      } else {
        const title = this.doc.createElement("h1");
        title.className = "knowledge-flow-title";
        title.textContent = file.basename;
        content.before(title);
      }
      article.prepend(this.metadata);
      this.updatePath(file);
      this.reason.setText(REASON_LABELS[reason]);
      this.reason.dataset.reason = reason;
      this.body.replaceChildren(article);
      this.ready = true;
      this.updatePreference();
      this.updateProgress();
      const observer = new ResizeObserver(() => this.updateProgress());
      observer.observe(this.body);
      observer.observe(article);
      this.component.register(() => observer.disconnect());
      this.syncVisibility();
    } catch (error) {
      if (ticket !== this.generation) return;
      if (this.component) this.removeChild(this.component);
      this.component = undefined;
      console.error("Knowledge Flow：无法渲染笔记", error);
      this.body.empty();
      this.showStatus("file-warning", "无法读取这篇笔记", "可打开原文查看，或者跳到下一篇。");
    } finally {
      if (ticket === this.generation) {
        this.busy = false;
        this.updateButtons();
      }
    }
  }

  private updateButtons(): void {
    const files = this.plugin.library();
    this.previous.disabled = this.busy || !this.order.canGoBack(files);
    this.next.disabled = this.busy || files.size === 0;
    this.original.disabled = this.busy || !this.note || !this.plugin.isEligible(this.note);
    this.footer.hidden = files.size === 0;
    this.body.setAttribute("aria-busy", String(this.busy));
  }

  private updatePath(file: TFile): void {
    this.path.setText(file.parent && !file.parent.isRoot() ? file.parent.path : "Vault 根目录");
    this.path.title = file.path;
  }

  private updateProgress(): void {
    const distance = this.body.scrollHeight - this.body.clientHeight;
    this.progress.hidden = !this.ready || distance <= 2;
    if (!this.progress.hidden) {
      this.progress.value = Math.min(100, Math.max(0, 100 * this.body.scrollTop / distance));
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
    if (!file || !this.plugin.isEligible(file)) return;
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

  private onArrow(event: KeyboardEvent, direction: -1 | 1): boolean {
    if (!this.opened || this.busy || event.isComposing) return true;
    const target = event.target;
    if (target instanceof this.doc.defaultView!.Element && target.closest(INTERACTIVE)
      && !target.closest(".knowledge-flow-actions button")) return true;
    if (direction === -1 ? this.previous.disabled : this.next.disabled) return true;
    this.navigate(direction);
    return false;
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
      gesture = {
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        atTop: handle || element.scrollTop <= 2,
        atBottom: handle || element.scrollTop + element.clientHeight >= element.scrollHeight - 2,
        maxHorizontal: 0,
        generation: this.generation,
      };
    }, { passive: true });
    listeners.registerDomEvent(element, "touchmove", (event) => {
      const touch = event.touches[0];
      if (!gesture || !touch) return;
      if (event.touches.length !== 1) {
        gesture = undefined;
        return;
      }
      gesture.maxHorizontal = Math.max(gesture.maxHorizontal, Math.abs(touch.clientX - gesture.x));
      const dy = touch.clientY - gesture.y;
      const atEdge = dy < 0 ? gesture.atBottom : gesture.atTop;
      if (atEdge && Math.abs(dy) > Math.max(12, gesture.maxHorizontal * 1.4) && event.cancelable) {
        event.preventDefault();
      }
    }, { passive: false });
    listeners.registerDomEvent(element, "touchcancel", () => { gesture = undefined; });
    listeners.registerDomEvent(element, "touchend", (event) => {
      const start = gesture;
      gesture = undefined;
      if (!start || start.generation !== this.generation) return;
      const touch = Array.from(event.changedTouches).find(({ identifier }) => identifier === start.id);
      if (!touch) return;
      const dx = Math.max(start.maxHorizontal, Math.abs(touch.clientX - start.x));
      const direction = swipeDirection(dx, touch.clientY - start.y, start.atTop, start.atBottom);
      if (direction) this.navigate(direction);
    }, { passive: true });
  }
}
