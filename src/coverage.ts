import { localDay, shiftLocalDays } from "./calendar.ts";
import type { NoteRecord } from "./store.ts";

export function librarySummary(
  files: Iterable<{ path: string }>,
  notes: ReadonlyMap<string, NoteRecord>,
  now = Date.now(),
) {
  const today = localDay(now);
  const cutoff7 = localDay(shiftLocalDays(now, -6));
  const cutoff30 = localDay(shiftLocalDays(now, -29));
  const daysSinceMonday = (new Date(now).getDay() + 6) % 7;
  const weeks = Array.from({ length: 4 }, (_, offset) => {
    const monday = shiftLocalDays(now, -daysSinceMonday - offset * 7);
    return {
      start: localDay(monday),
      end: offset === 0 ? today : localDay(shiftLocalDays(monday, 6)),
      distinct: 0,
    };
  });
  let total = 0;
  let read = 0;
  let coverage7 = 0;
  let coverage30 = 0;
  let activeSeconds = 0;
  for (const { path } of files) {
    total++;
    const record = notes.get(path);
    if (!record) continue;
    activeSeconds += record.stats.activeSeconds;
    if (!record.stats.effectiveVisits) continue;
    read++;
    const days = Object.keys(record.daily).filter((day) =>
      day >= cutoff30 && day <= today && record.daily[day]!.effectiveVisits > 0,
    );
    if (days.length) coverage30++;
    if (days.some((day) => day >= cutoff7)) coverage7++;
    for (const week of weeks) {
      if (days.some((day) => day >= week.start && day <= week.end)) week.distinct++;
    }
  }
  return { total, read, unread: total - read, activeSeconds, coverage7, coverage30, weeks };
}
