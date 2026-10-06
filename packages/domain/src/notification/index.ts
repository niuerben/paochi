export function localClock(at: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const v = (k: string) => parts.find((p) => p.type === k)?.value ?? '';
  return { day: `${v('year')}-${v('month')}-${v('day')}`, hour: Number(v('hour')) };
}
export function isQuiet(hour: number, start: number, end: number) {
  return start === end
    ? false
    : start > end
      ? hour >= start || hour < end
      : hour >= start && hour < end;
}
