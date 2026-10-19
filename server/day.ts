// Shared by the client and server. A task day runs from 04:00 to the next 04:00 in Beijing.
export const DAY_MS = 86_400_000;
const BEIJING_OFFSET_MS = 8 * 3_600_000;
const DAY_START_HOUR = 4;

export function dayKey(date: Date): string {
  return new Date(date.getTime() + BEIJING_OFFSET_MS - DAY_START_HOUR * 3_600_000)
    .toISOString()
    .slice(0, 10);
}

export function dayStart(day: string): Date {
  return new Date(`${day}T04:00:00+08:00`);
}

export function nextDayStart(day: string): Date {
  return new Date(dayStart(day).getTime() + DAY_MS);
}

export const previousDay = (day: string) => dayKey(new Date(dayStart(day).getTime() - DAY_MS));
