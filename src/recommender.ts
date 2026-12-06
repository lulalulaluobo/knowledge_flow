import type { LinkGraph } from "./graph.ts";
import { preferenceWeight, type Weights } from "./preferences.ts";
import { dueWeight } from "./review.ts";
import type { NoteStats } from "./store.ts";

export type ReadingMode = "random" | "related" | "mixed";
export type RecommendationReason = "direct" | "indirect" | "review" | "lowExposure" | "random";

export interface Recommendation<T> {
  item: T;
  reason: RecommendationReason;
}

export interface RecommendationContext<T> {
  current: T | undefined;
  recent: readonly T[];
  eligible: ReadonlySet<T>;
}

interface WeightedLink<T> extends Recommendation<T> {
  weight: number;
}

function relatedPool<T extends { path: string }>(
  current: T,
  graph: LinkGraph,
  resolve: (path: string) => T | undefined,
  includeIndirect: boolean,
): WeightedLink<T>[] {
  const first = graph.neighbors(current.path);
  const links: WeightedLink<T>[] = [];
  for (const path of first) {
    const item = resolve(path);
    if (item) links.push({ item, reason: "direct", weight: graph.isMutual(current.path, path) ? 4 : 3 });
  }
  if (links.length && !includeIndirect) return links;

  const second = new Set<string>();
  for (const middle of first) {
    for (const path of graph.neighbors(middle)) {
      if (path !== current.path && !first.has(path)) second.add(path);
    }
  }
  for (const path of second) {
    const item = resolve(path);
    if (item) links.push({ item, reason: "indirect", weight: 1 });
  }
  return links;
}

function outsideHistory<T>({ current, recent }: RecommendationContext<T>): (item: T) => boolean {
  const excluded = new Set(recent);
  return (item) => item !== current && !excluded.has(item);
}

function leastRecent<T>({ current, recent, eligible }: RecommendationContext<T>): T | undefined {
  return [...recent].reverse().find((item) => item !== current && eligible.has(item))
    ?? (current !== undefined && eligible.has(current) ? current : undefined);
}

export function recommendRelated<T extends { path: string }>(
  context: RecommendationContext<T>,
  getGraph: () => LinkGraph,
  resolveEligible: (path: string) => T | undefined,
  random = Math.random,
): Recommendation<T> | undefined {
  const { current, eligible } = context;
  const available = outsideHistory(context);
  if (current && random() < 0.7) {
    const links = relatedPool(current, getGraph(), (path) => {
      const item = resolveEligible(path);
      return item && available(item) ? item : undefined;
    }, false);
    if (links.length) {
      const { item, reason } = weightedPick(links, (link) => link.weight, random);
      return { item, reason };
    }
  }

  const fresh = [...eligible].filter(available);
  const item = (fresh.length ? sample(fresh, random) : undefined) ?? leastRecent(context);
  return item ? { item, reason: "random" } : undefined;
}

export function recommendMixed<T extends { path: string }>(
  context: RecommendationContext<T>,
  getGraph: () => LinkGraph,
  resolveEligible: (path: string) => T | undefined,
  getStats: (item: T) => NoteStats | undefined,
  weights: Readonly<Weights>,
  now = Date.now(),
  random = Math.random,
): Recommendation<T> | undefined {
  const available = outsideHistory(context);
  const candidates = [...context.eligible].filter(available);
  if (!candidates.length) {
    const item = leastRecent(context);
    return item ? { item, reason: "random" } : undefined;
  }

  const preference = (item: T) => preferenceWeight(getStats(item)?.preference);
  const branches: { weight: number; pick: () => Recommendation<T> }[] = [];
  if (weights.related > 0 && context.current) {
    const links = relatedPool(context.current, getGraph(), (path) => {
      const item = resolveEligible(path);
      return item && available(item) ? item : undefined;
    }, true);
    if (links.length) branches.push({
      weight: weights.related,
      pick: () => {
        const { item, reason } = weightedPick(links, (link) => link.weight * preference(link.item), random);
        return { item, reason };
      },
    });
  }
  if (weights.review > 0) {
    const due = candidates.map((item) => ({ item, weight: dueWeight(getStats(item), now) }))
      .filter(({ weight }) => weight > 0);
    if (due.length) branches.push({
      weight: weights.review,
      pick: () => ({
        item: weightedPick(due, (entry) => entry.weight * preference(entry.item), random).item,
        reason: "review",
      }),
    });
  }
  if (weights.lowExposure > 0) branches.push({
    weight: weights.lowExposure,
    pick: () => ({
      item: weightedPick(lowExposurePool(candidates, getStats, random), preference, random),
      reason: "lowExposure",
    }),
  });
  const pickRandom = (): Recommendation<T> => ({ item: sample(candidates, random), reason: "random" });
  if (weights.random > 0) branches.push({ weight: weights.random, pick: pickRandom });
  return branches.length ? weightedPick(branches, (branch) => branch.weight, random).pick() : pickRandom();
}

function lowExposurePool<T>(
  candidates: T[],
  getStats: (item: T) => NoteStats | undefined,
  random: () => number,
): T[] {
  const ranked = candidates.map((item) => {
    const stats = getStats(item);
    return { item, visits: stats?.effectiveVisits ?? 0, impressions: stats?.impressions ?? 0 };
  });
  const compare = (a: typeof ranked[number], b: typeof ranked[number]) =>
    a.visits - b.visits || a.impressions - b.impressions;
  ranked.sort(compare);
  const limit = Math.ceil(ranked.length * 0.2);
  const boundary = ranked[limit - 1]!;
  const better = ranked.filter((entry) => compare(entry, boundary) < 0);
  const tied = ranked.filter((entry) => compare(entry, boundary) === 0);
  const needed = limit - better.length;
  for (let i = 0; i < needed; i++) {
    const j = i + Math.floor(random() * (tied.length - i));
    [tied[i], tied[j]] = [tied[j]!, tied[i]!];
    better.push(tied[i]!);
  }
  return better.map(({ item }) => item);
}

function weightedPick<T>(items: T[], weight: (item: T) => number, random: () => number): T {
  let ticket = random() * items.reduce((sum, item) => sum + weight(item), 0);
  return items.find((item) => (ticket -= weight(item)) < 0) ?? items[items.length - 1]!;
}

function sample<T>(items: T[], random: () => number): T {
  return items[Math.floor(random() * items.length)]!;
}
