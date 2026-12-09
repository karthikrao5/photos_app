import type { GridItem } from '@photos/shared';

const dayFmt = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const monthFmt = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** 'YYYY-MM-DD' (a local calendar day, not an instant) as "Sat, 1 June 2024". */
export function formatDay(day: string): string {
  return dayFmt.format(new Date(`${day}T00:00:00Z`));
}

export function formatMonth(month: string): string {
  return monthFmt.format(new Date(`${month}-01T00:00:00Z`));
}

/** Approximate dates are shown as entered (D3.3) and marked in the grid. */
export function isApproximate(item: Pick<GridItem, 'precision'>): boolean {
  return item.precision !== null && item.precision !== 'exact' && item.precision !== 'day';
}
