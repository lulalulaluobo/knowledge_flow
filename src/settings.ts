import { App, FuzzySuggestModal, Modal, PluginSettingTab, Setting, type TFolder } from "obsidian";
import { DEFAULT_RETENTION } from "./fsrs.ts";
import { librarySummary } from "./coverage.ts";
import { parseTemplates } from "./cards.ts";
import type KnowledgeFlowPlugin from "./main.ts";
import { DEFAULT_WEIGHTS, WEIGHT_KEYS, normalizeWeights, type Weights } from "./preferences.ts";

const WEIGHT_LABELS: Record<keyof Weights, string> = {
  related: "双链关联",
  review: "间隔复习",
  lowExposure: "低曝光",
  random: "随机探索",
};
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });

function folderPath(folder: TFolder): string {
  return folder.isRoot() ? "" : folder.path;
}

class FolderPicker extends FuzzySuggestModal<TFolder> {
  constructor(app: App, private readonly plugin: KnowledgeFlowPlugin, private readonly refresh: () => void) {
    super(app);
    this.setPlaceholder("搜索资料库文件夹");
  }

  getItems(): TFolder[] {
    return this.app.vault.getAllFolders(true).filter((folder) =>
      !this.plugin.store.folders.includes(folderPath(folder)),
    );
  }

  getItemText(folder: TFolder): string {
    return folderPath(folder) || "整个 Vault";
  }

  onChooseItem(folder: TFolder): void {
    this.plugin.setFolders([...this.plugin.store.folders, folderPath(folder)]);
    this.refresh();
  }
}

function renderLibrary(container: HTMLElement, plugin: KnowledgeFlowPlugin, refresh: () => void): void {
  new Setting(container)
    .setName("资料库文件夹")
    .setDesc("可选择多个文件夹，自动包含子文件夹。")
    .addButton((button) => button.setButtonText("添加文件夹").setCta().onClick(() => {
      new FolderPicker(plugin.app, plugin, refresh).open();
    }));

  if (plugin.store.readOnly) {
    container.createEl("p", { text: "插件数据无法读取，本次设置和阅读记录仅在内存中生效。" });
  }
  for (const path of plugin.store.folders) {
    const setting = new Setting(container).setName(path || "整个 Vault");
    if (path && !plugin.app.vault.getFolderByPath(path)) setting.setDesc("文件夹不存在");
    setting.addButton((button) => button.setButtonText("移除").onClick(() => {
      plugin.setFolders(plugin.store.folders.filter((folder) => folder !== path));
      refresh();
    }));
  }
}

function duration(time: number): string {
  const seconds = Math.round(time);
  if (seconds < 60) return seconds + " 秒";
  return Math.floor(seconds / 60) + " 分 " + seconds % 60 + " 秒";
}

class NotePicker extends FuzzySuggestModal<string> {
  constructor(app: App, private readonly paths: string[], private readonly choose: (path: string) => void) {
    super(app);
    this.setPlaceholder("搜索资料库中的笔记");
  }

  getItems(): string[] { return this.paths; }
  getItemText(path: string): string { return path; }
  onChooseItem(path: string): void { this.choose(path); }
}

export class KnowledgeFlowSettings extends PluginSettingTab {
  private selected?: string;

  constructor(app: App, private readonly plugin: KnowledgeFlowPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.addClass("knowledge-flow-settings");
    renderLibrary(containerEl, this.plugin, () => this.display());
    new Setting(containerEl).setName("按卡片阅读")
      .setDesc("按一级、二级标题、顶格 callout 和分隔线把笔记拆成卡片，一屏一张。关闭后整篇显示。")
      .addToggle((toggle) => toggle.setValue(this.plugin.store.splitCards)
        .onChange((value) => this.plugin.setSplitCards(value)));
    new Setting(containerEl).setName("智能复习 · FSRS-6").setHeading();
    new Setting(containerEl)
      .setName("目标记忆保留率")
      .setDesc("希望在复习时仍能想起的比例。目标越高，复习越频繁。调整从下次自评生效，已有到期时间不变。")
      .addDropdown(dropdown => {
        for (let value = 80; value <= 97; value++) {
          dropdown.addOption(String(value), value + (value === DEFAULT_RETENTION ? "%（默认）" : "%"));
        }
        dropdown.setValue(String(this.plugin.store.retention)).onChange(value => {
          this.plugin.store.retention = Number(value);
          this.plugin.store.changed();
          this.plugin.flush();
          for (const view of this.plugin.views) view.updateStudy();
        });
      });
    new Setting(containerEl).setName("自定义问答模板").setHeading();
    containerEl.createEl("p", {text: "每行一个模板，格式为 标签 | 名称 | 揭晓按钮 | 答案分隔行。在笔记属性 tags 中添加标签，用二级标题分题，答案前单独写一行分隔符（例如 ===）。避免使用拆卡分隔线 ---。"});
    const editor = containerEl.createEl("textarea", {cls: "kf-templates", attr: {rows:"4", "aria-label":"自定义问答模板"}});
    editor.value = this.plugin.store.templates;
    const message = containerEl.createDiv({attr:{role:"status"}});
    containerEl.createEl("button", {text:"保存模板"}).onclick = () => {
      try {
        parseTemplates(editor.value);
        this.plugin.store.templates = editor.value;
        this.plugin.store.changed();
        this.plugin.flush();
        for (const view of this.plugin.views) view.reloadCards();
        message.setText("模板已应用");
      } catch (error) {
        message.setText(String(error));
      }
    };
    this.renderWeights(containerEl);
    const files = [...this.plugin.library()];
    const notes = this.plugin.store.notes;
    const summary = librarySummary(files, notes);

    new Setting(containerEl).setName("当前资料库统计").setHeading();
    const metrics = containerEl.createEl("dl", { cls: "knowledge-flow-metrics" });
    for (const [label, value] of [
      ["资料库笔记", `${summary.total} 篇`],
      ["已有效阅读", `${summary.read} 篇`],
      ["未有效阅读", `${summary.unread} 篇`],
      ["累计阅读", duration(summary.activeSeconds)],
    ] as const) {
      const metric = metrics.createDiv();
      metric.createEl("dt", { text: label });
      metric.createEl("dd", { text: value });
    }
    for (const [days, count] of [[7, summary.coverage7], [30, summary.coverage30]] as const) {
      const ratio = summary.total ? count / summary.total : 0;
      const label = `近 ${days} 天阅读覆盖率`;
      const row = containerEl.createDiv({ cls: "knowledge-flow-coverage" });
      const caption = row.createDiv({ cls: "knowledge-flow-stat-row" });
      caption.createSpan({ text: label });
      caption.createEl("strong", { text: `${percent.format(ratio)}（${count}/${summary.total} 篇）` });
      row.createEl("progress", {
        cls: "knowledge-flow-coverage-progress",
        attr: { max: "1", value: String(ratio), "aria-label": label },
      });
    }
    new Setting(containerEl).setName("每周有效阅读篇数").setDesc("同一篇笔记在每周只计一次。").setHeading();
    const weeks = containerEl.createEl("ul", { cls: "knowledge-flow-weeks" });
    for (const week of summary.weeks) {
      const row = weeks.createEl("li", { cls: "knowledge-flow-stat-row" });
      row.createSpan({ cls: "knowledge-flow-stat-label", text: `${week.start} 至 ${week.end}` });
      row.createSpan({ text: `${week.distinct} 篇` });
    }
    const file = files.find((candidate) => candidate.path === this.selected);
    const detail = new Setting(containerEl)
      .setName(file?.path ?? "单篇阅读记录")
      .addButton((button) => button.setButtonText("选择笔记").setDisabled(!files.length).onClick(() => {
        new NotePicker(this.app, files.map((file) => file.path), (path) => {
          this.selected = path;
          this.display();
        }).open();
      }));
    if (file) {
      const stats = notes.get(file.path)?.stats;
      detail.setDesc(
        `曝光 ${stats?.impressions ?? 0} 次 · 有效阅读 ${stats?.effectiveVisits ?? 0} 次 · 累计 ${duration(stats?.activeSeconds ?? 0)}`,
      );
      const details = containerEl.createEl("dl", { cls: "knowledge-flow-note-details" });
      const memory = stats?.fsrs?.current;
      if (memory) {
        for (const [label, value] of [
          ["记忆稳定性", memory.stability.toFixed(2) + " 天"],
          ["难度", memory.difficulty.toFixed(1) + " / 10"],
          ["智能复习记录", memory.reviews + " 次 · 忘了 " + memory.misses + " 次"],
        ] as const) {
          const row = details.createDiv({ cls: "knowledge-flow-stat-row" });
          row.createEl("dt", { cls: "knowledge-flow-stat-label", text: label });
          row.createEl("dd", { text: value });
        }
      }
      for (const [label, timestamp] of [
        ["最近曝光", stats?.lastShownAt],
        ["最近有效阅读", stats?.lastReadAt],
        ["计划复习", stats?.nextReviewAt],
      ] as const) {
        const row = details.createDiv({ cls: "knowledge-flow-stat-row" });
        row.createEl("dt", { cls: "knowledge-flow-stat-label", text: label });
        row.createEl("dd", { text: this.formatTime(timestamp) });
      }
    }
  }

  private renderWeights(container: HTMLElement): void {
    new Setting(container).setName("个人推荐权重").setHeading()
      .setDesc("滑块调整相对权重。全为 0 时使用随机探索。")
      .addButton((button) => button.setButtonText("恢复默认值").onClick(() => {
        this.plugin.setWeights(DEFAULT_WEIGHTS);
        this.display();
      }));
    const descriptions = new Map<keyof Weights, Setting>();
    const updateShares = () => {
      const shares = normalizeWeights(this.plugin.store.weights);
      for (const [key, setting] of descriptions) setting.setDesc(percent.format(shares[key]));
    };
    for (const key of WEIGHT_KEYS) {
      const setting = new Setting(container).setName(WEIGHT_LABELS[key]).addSlider((slider) => {
        slider.sliderEl.setAttribute("aria-label", WEIGHT_LABELS[key]);
        slider.setLimits(0, 100, 1).setValue(this.plugin.store.weights[key]).setDynamicTooltip().onChange((value) => {
          this.plugin.setWeights({ ...this.plugin.store.weights, [key]: value });
          updateShares();
        });
      });
      descriptions.set(key, setting);
    }
    updateShares();
  }

  private formatTime(timestamp?: number | null): string {
    return timestamp == null ? "—" : new Date(timestamp).toLocaleString();
  }
}

export class LibraryModal extends Modal {
  constructor(app: App, private readonly plugin: KnowledgeFlowPlugin) {
    super(app);
  }

  onOpen(): void {
    this.setTitle("知识流资料库");
    this.contentEl.empty();
    renderLibrary(this.contentEl, this.plugin, () => this.onOpen());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
