import { Notice, Plugin, TFile, type WorkspaceLeaf } from "obsidian";
import { LinkGraph } from "./graph.ts";
import type { NotePreference, Weights } from "./preferences.ts";
import { inLibrary } from "./reading-order.ts";
import { recommendMixed, recommendRelated, type ReadingMode, type Recommendation, type RecommendationContext } from "./recommender.ts";
import { LibraryModal, KnowledgeFlowSettings } from "./settings.ts";
import { Store } from "./store.ts";
import { KnowledgeFlowView, VIEW_TYPE } from "./view.ts";

export default class KnowledgeFlowPlugin extends Plugin {
  readonly store = new Store((data) => this.saveData(data));
  readonly views = new Set<KnowledgeFlowView>();
  private files?: Set<TFile>;
  private links?: LinkGraph;
  private linksChangedPaths = false;
  private refreshTimer?: number;
  private opening?: Promise<void>;
  private fullscreenDocument?: Document;
  private unloading = false;
  private saveFailed = false;

  async onload(): Promise<void> {
    try {
      this.store.load(await this.loadData());
    } catch (error) {
      this.store.readOnly = true;
      console.error("Knowledge Flow：无法读取插件数据", error);
      new Notice("知识流数据无法读取。原数据已保留，本次改动仅在内存中生效。");
    }

    this.registerView(VIEW_TYPE, (leaf) => new KnowledgeFlowView(leaf, this));
    this.addRibbonIcon("book-open", "打开知识流", () => this.openFeed());
    this.addCommand({ id: "open", name: "Open Knowledge Flow", callback: () => this.openFeed() });
    this.addSettingTab(new KnowledgeFlowSettings(this.app, this));

    this.registerEvent(this.app.vault.on("create", () => this.refreshLibrary()));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      this.invalidateLinks();
      this.store.remove(file.path);
      this.refreshLibrary();
      this.flush();
    }));
    this.registerEvent(this.app.vault.on("rename", (file, previous) => {
      this.invalidateLinks();
      this.store.move(previous, file.path);
      this.refreshLibrary();
      this.flush();
    }));
    this.registerEvent(this.app.metadataCache.on("resolve", (file) => {
      if (file.extension === "md") this.updateOutgoing(this.links, file.path);
    }));
    this.registerEvent(this.app.metadataCache.on("resolved", () => {
      if (!this.linksChangedPaths) return;
      this.links = undefined;
      this.linksChangedPaths = false;
    }));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.syncViews()));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.syncViews()));
    this.app.workspace.onLayoutReady(() => this.refreshLibrary());
    this.registerInterval(window.setInterval(() => this.flush(), 10_000));
    this.register(() => window.clearTimeout(this.refreshTimer));
  }

  onunload(): void {
    this.unloading = true;
    this.syncFullscreen();
    for (const view of this.views) view.settle();
    this.flush();
  }

  library(): ReadonlySet<TFile> {
    if (!this.files) {
      this.files = new Set(this.app.vault.getMarkdownFiles().filter((file) =>
        inLibrary(file.path, this.store.folders),
      ));
    }
    return this.files;
  }

  isEligible(file: TFile): boolean {
    return this.library().has(file) && this.app.vault.getFileByPath(file.path) === file;
  }

  setFolders(folders: string[]): void {
    this.store.setFolders(folders);
    this.refreshLibrary();
    this.flush();
  }

  setMode(mode: ReadingMode): void {
    this.store.setMode(mode);
    for (const view of this.views) view.updateMode();
    this.flush();
  }

  setWeights(weights: Readonly<Weights>): void {
    this.store.setWeights(weights);
    for (const view of this.views) view.invalidateQueue();
    this.flush();
  }

  setSplitCards(value: boolean): void {
    this.store.setSplitCards(value);
    for (const view of this.views) view.reloadCards();
    this.flush();
  }

  setPreference(file: TFile, preference: NotePreference): void {
    if (!this.isEligible(file)) return;
    this.store.setPreference(file.path, preference);
    for (const view of this.views) {
      view.updatePreference();
      view.invalidateQueue();
    }
    this.flush();
  }

  recommend(context: RecommendationContext<TFile>): Recommendation<TFile> | undefined {
    const resolve = (path: string): TFile | undefined => {
      const file = this.app.vault.getFileByPath(path);
      return file && context.eligible.has(file) ? file : undefined;
    };
    const graph = () => this.linkGraph();
    if (this.store.mode === "mixed") {
      return recommendMixed(context, graph, resolve, (file) => this.store.notes.get(file.path)?.stats, this.store.weights);
    }
    return recommendRelated(context, graph, resolve);
  }

  configureLibrary(): void {
    new LibraryModal(this.app, this).open();
  }

  flush(): void {
    void this.store.flush().then(() => {
      this.saveFailed = false;
    }).catch((error: unknown) => {
      if (this.saveFailed) return;
      this.saveFailed = true;
      console.error("Knowledge Flow：无法保存插件数据", error);
      new Notice("知识流数据暂时无法保存，将自动重试。");
    });
  }

  private invalidateLinks(): void {
    this.links = undefined;
    this.linksChangedPaths = true;
  }

  private linkGraph(): LinkGraph {
    if (!this.links) {
      this.links = new LinkGraph();
      for (const source of Object.keys(this.app.metadataCache.resolvedLinks)) {
        this.updateOutgoing(this.links, source);
      }
    }
    return this.links;
  }

  private updateOutgoing(graph: LinkGraph | undefined, source: string): void {
    if (!graph) return;
    const { vault, metadataCache } = this.app;
    const links = vault.getFileByPath(source)?.extension === "md" ? metadataCache.resolvedLinks[source] : undefined;
    const targets = Object.keys(links ?? {}).filter((path) => vault.getFileByPath(path)?.extension === "md");
    graph.replaceOutgoing(source, targets);
  }

  private refreshLibrary(): void {
    this.files = undefined;
    if (this.refreshTimer !== undefined) return;
    this.refreshTimer = window.setTimeout(() => {
      this.refreshTimer = undefined;
      for (const view of this.views) view.refreshLibrary();
    }, 0);
  }

  private syncViews(): void {
    this.syncFullscreen();
    for (const view of this.views) view.syncVisibility();
  }

  syncFullscreen(): void {
    const view = this.unloading ? null : this.app.workspace.getActiveViewOfType(KnowledgeFlowView);
    const doc = view?.getFullscreenDocument();
    if (doc === this.fullscreenDocument) return;
    this.fullscreenDocument?.body.classList.remove("knowledge-flow-fullscreen");
    this.fullscreenDocument = doc;
    doc?.body.classList.add("knowledge-flow-fullscreen");
  }

  private openFeed(): void {
    this.opening ??= this.revealFeed().catch((error: unknown) => {
      console.error("Knowledge Flow：无法打开阅读视图", error);
      new Notice("无法打开知识流，请重试。");
    }).finally(() => { this.opening = undefined; });
  }

  private async revealFeed(): Promise<void> {
    let leaf: WorkspaceLeaf | undefined = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      const current = this.app.workspace.getLeaf(false);
      leaf = current.getViewState().type === "empty" ? current : this.app.workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await this.app.workspace.revealLeaf(leaf);
    this.app.workspace.setActiveLeaf(leaf);
    if (leaf.view instanceof KnowledgeFlowView) leaf.view.focusReader();
    this.syncFullscreen();
  }
}
