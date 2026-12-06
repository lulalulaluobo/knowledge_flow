import { localDay } from "./calendar.ts";
import { advanceReview } from "./review.ts";
import type { NoteRecord } from "./store.ts";

const IDLE_MS = 90_000;
const EFFECTIVE_MS = 5_000;
const MAX_TICK_MS = 1_500;

function daily(record: NoteRecord, wall: number) {
  return record.daily[localDay(wall)] ??= { impressions: 0, effectiveVisits: 0, activeSeconds: 0 };
}

export class ReadingSession {
  private lastActivity: number;
  private started?: number;
  private activeMs = 0;

  constructor(
    private readonly record: NoteRecord,
    mono: number,
    wall: number,
    private readonly changed: () => void,
  ) {
    this.started = this.lastActivity = mono;
    record.stats.impressions++;
    record.stats.lastShownAt = wall;
    daily(record, wall).impressions++;
    changed();
  }

  tick(mono: number, wall: number): void {
    if (this.started === undefined) return;
    const cutoff = Math.min(mono, this.lastActivity + IDLE_MS);
    const elapsed = Math.min(MAX_TICK_MS, Math.max(0, cutoff - this.started));
    this.started = mono;
    if (elapsed === 0) return;

    const end = wall - (mono - cutoff);
    const beginning = end - elapsed;
    const midnight = new Date(end);
    midnight.setHours(0, 0, 0, 0);
    const previousDayMs = Math.max(0, midnight.getTime() - beginning);
    if (previousDayMs > 0) daily(this.record, beginning).activeSeconds += previousDayMs / 1000;
    daily(this.record, end).activeSeconds += (elapsed - previousDayMs) / 1000;
    this.record.stats.activeSeconds += elapsed / 1000;

    if (this.activeMs < EFFECTIVE_MS && this.activeMs + elapsed >= EFFECTIVE_MS) {
      const reached = beginning + EFFECTIVE_MS - this.activeMs;
      this.record.stats.effectiveVisits++;
      this.record.stats.lastReadAt = reached;
      daily(this.record, reached).effectiveVisits++;
      advanceReview(this.record.stats, reached);
    }
    this.activeMs += elapsed;
    this.changed();
  }

  activity(mono: number, wall: number): void {
    this.tick(mono, wall);
    this.lastActivity = mono;
  }

  pause(mono: number, wall: number): void {
    this.tick(mono, wall);
    this.started = undefined;
  }

  resume(mono: number): void {
    if (this.started === undefined) this.started = this.lastActivity = mono;
  }
}
