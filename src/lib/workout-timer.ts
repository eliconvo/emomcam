export const MIN_INTERVAL_MINUTES = 1;
export const MAX_INTERVAL_MINUTES = 60;

export function getBeepIndex(elapsedMilliseconds: number, intervalMinutes: number): number {
  if (!Number.isFinite(elapsedMilliseconds) || !Number.isFinite(intervalMinutes) || intervalMinutes <= 0) {
    return 0;
  }

  return Math.floor(Math.max(0, elapsedMilliseconds) / (intervalMinutes * 60_000));
}

export function getMillisecondsUntilNextBeep(
  elapsedMilliseconds: number,
  intervalMinutes: number,
): number {
  if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) return 0;

  const intervalMilliseconds = intervalMinutes * 60_000;
  const elapsedWithinInterval = Math.max(0, elapsedMilliseconds) % intervalMilliseconds;
  return intervalMilliseconds - elapsedWithinInterval;
}

export function formatElapsedTime(milliseconds: number): string {
  const totalSeconds = Math.floor(Math.max(0, milliseconds) / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}