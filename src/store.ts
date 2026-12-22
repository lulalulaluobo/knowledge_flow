import { localDay, shiftLocalDays } from "./calendar.ts";
import { DEFAULT_WEIGHTS, WEIGHT_KEYS, notePreference, validatedWeights, type NotePreference, type Weights } from "./preferences.ts";
import { inSubtree } from "./reading-order.ts";
import type { ReadingMode } from "./recommender.ts";
import { DEFAULT_RETENTION, readSchedule, retentionPercent, type Schedule } from "./fsrs.ts";
import { migrateReview } from "./review.ts";
import { parseTemplates } from "./cards.ts";
import { grades, positions, sameCard, type Grade, type Position } from "./study.ts";

interface Metrics {
  impressions: number;
  effectiveVisits: number;
  activeSeconds: number;
}

export interface NoteStats extends Metrics {
  fsrs?: Schedule;
  grade?: Grade;
  gradeDay?: string;
  baseLevel?: number;
  lastShownAt: number | null;
  lastReadAt: number | null;
  reviewLevel: number;
  lastReviewDay: string | null;
  nextReviewAt: number | null;
  preference: NotePreference;
}

export interface NoteRecord {
  stats: NoteStats;
  daily: Record<string, Metrics>;
}

const VERSION = 3;
const emptyMetrics = (): Metrics => ({ impressions: 0, effectiveVisits: 0, activeSeconds: 0 });
const emptyRecord = (): NoteRecord => ({
  stats: {
    ...emptyMetrics(), lastShownAt: null, lastReadAt: null,
    reviewLevel: 0, lastReviewDay: null, nextReviewAt: null, preference: "normal",
  },
  daily: {},
});

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("无效的数据对象");
  return value as Record<string, unknown>;
}

function nonnegative(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("无效的统计值");
  return value;
}

function metrics(value: unknown): Metrics {
  const data = object(value);
  return {
    impressions: nonnegative(data.impressions),
    effectiveVisits: nonnegative(data.effectiveVisits),
    activeSeconds: nonnegative(data.activeSeconds),
  };
}

function noteRecord(value: unknown, daily: unknown, migrate: boolean): NoteRecord {
  const stats = object(value);
  const record: NoteRecord = {
    stats: {
      ...metrics(stats),
      ...(stats.fsrs != null ? { fsrs: readSchedule(stats.fsrs) } : {}),
      ...(typeof stats.grade === "string" && Object.prototype.hasOwnProperty.call(grades, stats.grade) ? {
        grade: stats.grade as Grade, gradeDay: String(stats.gradeDay),
        ...(stats.baseLevel != null ? { baseLevel: Math.min(5, Math.floor(nonnegative(stats.baseLevel))) } : {}),
      } : {}),
      lastShownAt: stats.lastShownAt == null ? null : nonnegative(stats.lastShownAt),
      lastReadAt: stats.lastReadAt == null ? null : nonnegative(stats.lastReadAt),
      reviewLevel: Math.min(5, Math.floor(nonnegative(stats.reviewLevel ?? 0))),
      lastReviewDay: typeof stats.lastReviewDay === "string" ? stats.lastReviewDay : null,
      nextReviewAt: stats.nextReviewAt == null ? null : nonnegative(stats.nextReviewAt),
      preference: notePreference(stats.preference),
    },
    daily: Object.fromEntries(Object.entries(object(daily)).map(([day, data]) => [day, metrics(data)])),
  };
  if (migrate) {
    const readDays = Object.keys(record.daily).filter((day) => record.daily[day]!.effectiveVisits > 0);
    migrateReview(record.stats, readDays);
  }
  return record;
}

export class Store {
  readonly notes = new Map<string, NoteRecord>();
  readonly archived: { path: string; record: NoteRecord }[] = [];
  folders: string[] = [];
  mode: ReadingMode = "random";
  weights: Readonly<Weights> = { ...DEFAULT_WEIGHTS };
  splitCards = true;
  retention = DEFAULT_RETENTION;
  history: Position[] = [];
  favorites: Position[] = [];
  templates = "study/qa | 自测 | 揭晓答案 | ===";
  private prunedDay = "";
  readOnly = false;
  private revision = 0;
  private savedRevision = 0;
  private saving?: Promise<void>;

  constructor(private readonly write: (data: unknown) => Promise<void>) {}

  load(value: unknown): void {
    if (value == null) return;
    try {
      const data = object(value);
      if (data.schemaVersion !== undefined && data.schemaVersion !== 1 && data.schemaVersion !== 2 && data.schemaVersion !== VERSION) {
        throw new Error("不支持的数据版本");
      }
      const migrate = data.schemaVersion === undefined || data.schemaVersion === 1;
      const settings = object(data.settings);
      const folders = settings.folders;
      if (!Array.isArray(folders) || folders.some((folder) => typeof folder !== "string")) {
        throw new Error("无效的资料库配置");
      }
      const daily = object(data.daily ?? {});
      const notes = Object.entries(object(data.notes)).map(([path, stats]) =>
        [path, noteRecord(stats, Object.prototype.hasOwnProperty.call(daily, path) ? daily[path] : {}, migrate)] as const,
      );
      const archived = data.archived ?? [];
      if (!Array.isArray(archived)) throw new Error("无效的历史记录");
      const records = archived.map((value: unknown) => {
        const entry = object(value);
        const record = object(entry.record);
        if (typeof entry.path !== "string") throw new Error("无效的笔记路径");
        return { path: entry.path, record: noteRecord(record.stats, record.daily, migrate) };
      });
      this.folders = [...new Set<string>(folders)];
      this.mode = settings.mode === "related" || settings.mode === "mixed" ? settings.mode : "random";
      this.weights = validatedWeights(settings.weights);
      this.splitCards = settings.splitCards !== false;
      this.retention = retentionPercent(settings.retention);
      this.history = positions(data.history).slice(0, 100);
      this.favorites = positions(data.favorites);
      if (typeof settings.templates === "string") {
        parseTemplates(settings.templates);
        this.templates = settings.templates;
      }
      for (const [path, record] of notes) this.notes.set(path, record);
      this.archived.push(...records);
      if (migrate) this.changed();
    } catch (error) {
      this.readOnly = true;
      throw error;
    }
  }

  setFolders(folders: string[]): void {
    this.folders = [...new Set(folders)];
    this.changed();
  }

  setMode(mode: ReadingMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.changed();
  }

  setSplitCards(value: boolean): void {
    if (this.splitCards === value) return;
    this.splitCards = value;
    this.changed();
  }

  setWeights(weights: Readonly<Weights>): void {
    const next = validatedWeights(weights);
    if (WEIGHT_KEYS.every((key) => next[key] === this.weights[key])) return;
    this.weights = next;
    this.changed();
  }

  setPreference(path: string, preference: NotePreference): void {
    if ((this.notes.get(path)?.stats.preference ?? "normal") === preference) return;
    this.record(path).stats.preference = preference;
    this.changed();
  }

  record(path: string): NoteRecord {
    let record = this.notes.get(path);
    if (!record) {
      record = emptyRecord();
      this.notes.set(path, record);
    }
    return record;
  }

  visit(p: Position): void {
    this.history = [p, ...this.history.filter(prev => prev.path !== p.path)].slice(0, 100);
    this.changed();
  }

  toggleFavorite(p: Position): boolean {
    const i = this.favorites.findIndex(other => sameCard(p, other));
    if (i < 0) this.favorites.unshift({ ...p, time: Date.now() });
    else this.favorites.splice(i, 1);
    this.changed();
    return i < 0;
  }

  move(oldPath: string, newPath: string): void {
    if (oldPath === newPath) return;
    for (const p of [...this.history, ...this.favorites]) {
      if (inSubtree(p.path, oldPath)) {
        p.path = newPath + p.path.slice(oldPath.length);
        this.changed();
      }
    }
    const moved = [...this.notes].filter(([path]) => inSubtree(path, oldPath));
    for (const [path] of moved) this.notes.delete(path);
    for (const [path, record] of moved) {
      const target = newPath + path.slice(oldPath.length);
      const existing = this.notes.get(target);
      if (existing) this.archived.push({ path: target, record: existing });
      this.notes.set(target, record);
    }
    const folders = this.folders.map((path) =>
      inSubtree(path, oldPath) ? newPath + path.slice(oldPath.length) : path,
    );
    if (folders.some((path, index) => path !== this.folders[index])) this.setFolders(folders);
    if (moved.length) this.changed();
  }

  remove(path: string): void {
    this.history = this.history.filter(p => !inSubtree(p.path, path));
    this.favorites = this.favorites.filter(p => !inSubtree(p.path, path));
    this.changed();
    for (const [key, record] of this.notes) {
      if (!inSubtree(key, path)) continue;
      this.archived.push({ path: key, record });
      this.notes.delete(key);
      this.changed();
    }
  }

  changed(): void {
    this.revision++;
  }

  flush(): Promise<void> {
    if (this.readOnly || this.revision === this.savedRevision) return Promise.resolve();
    if (!this.saving) {
      this.saving = this.save().finally(() => { this.saving = undefined; });
    }
    return this.saving;
  }

  private async save(): Promise<void> {
    while (this.savedRevision !== this.revision) {
      const revision = this.revision;
      const oldest = localDay(shiftLocalDays(Date.now(), -29));
      const prune = (daily: NoteRecord["daily"]): void => {
        for (const day of Object.keys(daily)) if (day < oldest) delete daily[day];
      };
      if (this.prunedDay !== oldest) {
        for (const record of this.notes.values()) prune(record.daily);
        for (const { record } of this.archived) prune(record.daily);
        this.prunedDay = oldest;
      }
      const snapshot = structuredClone({
        schemaVersion: VERSION,
        settings: { folders: this.folders, mode: this.mode, weights: this.weights, splitCards: this.splitCards, templates: this.templates, retention: this.retention },
        favorites: this.favorites, history: this.history,
        notes: Object.fromEntries([...this.notes].map(([path, record]) => [path, record.stats])),
        daily: Object.fromEntries([...this.notes].map(([path, record]) => [path, record.daily])),
        archived: this.archived,
      });
      await this.write(snapshot);
      this.savedRevision = revision;
    }
  }
}
