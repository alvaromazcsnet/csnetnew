const dayFormat = new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** 2026-02-03 -> 3 Feb 2026. Dates are calendar dates, so they're formatted in UTC to avoid shifting a day. */
export function day(value: string | null | undefined, fallback = ''): string {
  if (!value) return fallback;
  const d = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? value : dayFormat.format(d);
}

/** Today as YYYY-MM-DD in the person's own time zone. */
export function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fullName(c: { firstName: string; lastName: string; preferredName?: string | null }): string {
  return `${c.firstName} ${c.lastName}`;
}

export const statusLabel = { waitlist: 'Waitlist', open: 'Open', closed: 'Closed' } as const;
