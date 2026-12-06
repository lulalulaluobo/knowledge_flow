import type { Recommendation, RecommendationContext } from "./recommender.ts";

export function inLibrary(path: string, folders: readonly string[]): boolean {
  return folders.some((folder) => folder === "" || path.startsWith(folder + "/"));
}

export function inSubtree(path: string, root: string): boolean {
  return path === root || path.startsWith(root + "/");
}

export class ReadingOrder<T> {
  private seen = new Set<T>();
  private history: Recommendation<T>[] = [];
  private recent: T[] = [];
  private cursor = -1;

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
    const entry = recommend
      ? recommend({ current, recent: this.recent, eligible })
      : { item: this.nextRandom(eligible, current), reason: "random" as const };
    if (!entry) return;
    this.history.push(entry);
    this.cursor = this.history.length - 1;
    return entry.item;
  }

  canGoBack(eligible: ReadonlySet<T>): boolean {
    return this.history.some(({ item }, index) => index < this.cursor && eligible.has(item));
  }

  private nextRandom(eligible: ReadonlySet<T>, current: T | undefined): T {
    for (const item of this.seen) {
      if (!eligible.has(item)) this.seen.delete(item);
    }
    if (current !== undefined && eligible.size > 1 && eligible.has(current)) {
      this.seen.add(current);
    }
    let remaining = [...eligible].filter((item) => !this.seen.has(item));
    if (!remaining.length) {
      this.seen.clear();
      remaining = [...eligible].filter((item) => eligible.size === 1 || item !== current);
    }
    const item = remaining[Math.floor(this.random() * remaining.length)]!;
    this.seen.add(item);
    return item;
  }
}

export function swipeDirection(dx: number, dy: number, atTop: boolean, atBottom: boolean): -1 | 1 | null {
  if (Math.abs(dy) < 64 || Math.abs(dy) <= Math.abs(dx) * 1.4) return null;
  if (dy < 0 && atBottom) return 1;
  if (dy > 0 && atTop) return -1;
  return null;
}
