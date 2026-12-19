import type { Recommendation, RecommendationContext } from "./recommender.ts";

export function inLibrary(path: string, folders: readonly string[]): boolean {
  return folders.some((folder) => folder === "" || path.startsWith(folder + "/"));
}

export function inSubtree(path: string, root: string): boolean {
  return path === root || path.startsWith(root + "/");
}

interface Queued<T> {
  entry: Recommendation<T>;
  after: T | undefined;
  random: boolean;
  resetSeen: boolean;
}

export class ReadingOrder<T> {
  private seen = new Set<T>();
  private history: Recommendation<T>[] = [];
  private recent: T[] = [];
  private cursor = -1;
  private queued?: Queued<T>;

  constructor(private readonly random = Math.random) {}

  get reason(): Recommendation<T>["reason"] {
    return this.history[this.cursor]?.reason ?? "random";
  }

  markShown(item: T): void {
    this.recent = [item, ...this.recent.filter((previous) => previous !== item)].slice(0, 5);
  }

  move(
    direction: -1 | 1,
    eligible: ReadonlySet<T>,
    recommend?: (context: RecommendationContext<T>) => Recommendation<T> | undefined,
  ): T | undefined {
    for (let i = this.cursor + direction; i >= 0 && i < this.history.length; i += direction) {
      const { item } = this.history[i]!;
      if (eligible.has(item)) {
        this.cursor = i;
        return item;
      }
    }
    if (direction === -1 || !eligible.size) return;

    const current = this.history[this.cursor]?.item;
    const next = this.upcoming(eligible, recommend);
    this.queued = undefined;
    if (!next) return;
    if (next.random) {
      for (const item of this.seen) {
        if (!eligible.has(item)) this.seen.delete(item);
      }
      if (next.resetSeen) this.seen.clear();
      else if (current !== undefined && eligible.size > 1 && eligible.has(current)) this.seen.add(current);
      this.seen.add(next.entry.item);
    }
    this.history.push(next.entry);
    this.cursor = this.history.length - 1;
    return next.entry.item;
  }

  /** 预先确定下一篇，供预加载使用；随后的 move(1) 会沿用同一结果，不提前修改已读集合。 */
  peek(
    eligible: ReadonlySet<T>,
    recommend?: (context: RecommendationContext<T>) => Recommendation<T> | undefined,
  ): Recommendation<T> | undefined {
    for (let i = this.cursor + 1; i < this.history.length; i++) {
      if (eligible.has(this.history[i]!.item)) return this.history[i];
    }
    if (!eligible.size) return;
    return this.upcoming(eligible, recommend)?.entry;
  }

  clearQueue(): void {
    this.queued = undefined;
  }

  select(item: T): void {
    this.clearQueue();
    if (this.history[this.cursor]?.item === item) return;
    this.history.splice(this.cursor + 1);
    this.history.push({ item, reason: "direct" });
    this.cursor = this.history.length - 1;
    this.seen.add(item);
  }

  private upcoming(
    eligible: ReadonlySet<T>,
    recommend?: (context: RecommendationContext<T>) => Recommendation<T> | undefined,
  ): Queued<T> | undefined {
    const current = this.history[this.cursor]?.item;
    const queued = this.queued;
    if (
      queued
      && queued.after === current
      && queued.random === !recommend
      && eligible.has(queued.entry.item)
      && (eligible.size === 1 || queued.entry.item !== current)
    ) {
      return queued;
    }
    if (recommend) {
      const entry = recommend({ current, recent: this.recent, eligible });
      return this.queued = entry && { entry, after: current, random: false, resetSeen: false };
    }
    const picked = this.pickRandom(eligible, current);
    return this.queued = {
      entry: { item: picked.item, reason: "random" },
      after: current,
      random: true,
      resetSeen: picked.resetSeen,
    };
  }

  canGoBack(eligible: ReadonlySet<T>): boolean {
    return this.history.some(({ item }, index) => index < this.cursor && eligible.has(item));
  }

  private pickRandom(eligible: ReadonlySet<T>, current: T | undefined): { item: T; resetSeen: boolean } {
    const excluded = new Set<T>();
    for (const item of this.seen) {
      if (eligible.has(item)) excluded.add(item);
    }
    if (current !== undefined && eligible.size > 1 && eligible.has(current)) {
      excluded.add(current);
    }
    let remaining = [...eligible].filter((item) => !excluded.has(item));
    let resetSeen = false;
    if (!remaining.length) {
      resetSeen = true;
      remaining = [...eligible].filter((item) => eligible.size === 1 || item !== current);
    }
    return { item: remaining[Math.floor(this.random() * remaining.length)]!, resetSeen };
  }
}

export function swipeDirection(dx: number, dy: number, atTop: boolean, atBottom: boolean): -1 | 1 | null {
  if (Math.abs(dy) < 64 || Math.abs(dy) <= Math.abs(dx) * 1.4) return null;
  if (dy < 0 && atBottom) return 1;
  if (dy > 0 && atTop) return -1;
  return null;
}
