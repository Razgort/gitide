const RELATIVE = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
];

/** "3 days ago" reads faster than a timestamp when scanning a list. */
export function relativeDate(unixSeconds: number): string {
  const delta = unixSeconds - Date.now() / 1000;
  const magnitude = Math.abs(delta);
  for (const [unit, seconds] of UNITS) {
    if (magnitude >= seconds) {
      return RELATIVE.format(Math.round(delta / seconds), unit);
    }
  }
  return RELATIVE.format(Math.round(delta), 'second');
}

/** The full timestamp, for tooltips and for the detail pane. */
export function absoluteDate(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toLocaleString();
}
