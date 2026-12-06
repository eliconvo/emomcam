export const MIN_INTERVAL_SECONDS = 1;
export const MAX_INTERVAL_SECONDS = 3_600;
export const COUNTDOWN_DURATION_SECONDS = 10;
export const SUGGESTED_INTERVALS_SECONDS = [15, 20, 30, 60] as const;

export type TimerDisplayMode = "total" | "rounds";

export function getCountdownRemainingSeconds(
  elapsedMilliseconds: number,
  durationSeconds = COUNTDOWN_DURATION_SECONDS,
): number {
  if (
    !Number.isFinite(elapsedMilliseconds) ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0
  ) {
    return 0;
  }

  const elapsedSeconds = Math.floor(Math.max(0, elapsedMilliseconds) / 1_000);
  return Math.max(0, Math.ceil(durationSeconds) - elapsedSeconds);
}

export function getBeepIndex(elapsedMilliseconds: number, intervalSeconds: number): number {
  if (
    !Number.isFinite(elapsedMilliseconds) ||
    !Number.isFinite(intervalSeconds) ||
    intervalSeconds <= 0
  ) {
    return 0;
  }

  return Math.floor(Math.max(0, elapsedMilliseconds) / (intervalSeconds * 1_000));
}

export function getRoundNumber(elapsedMilliseconds: number, intervalSeconds: number): number {
  return getBeepIndex(elapsedMilliseconds, intervalSeconds) + 1;
}

export function getMillisecondsUntilNextBeep(
  elapsedMilliseconds: number,
  intervalSeconds: number,
): number {
  if (!Number.isFinite(intervalSeconds) || intervalSeconds <= 0) return 0;

  const intervalMilliseconds = intervalSeconds * 1_000;
  const elapsedWithinInterval = Math.max(0, elapsedMilliseconds) % intervalMilliseconds;
  return intervalMilliseconds - elapsedWithinInterval;
}

export function getRoundRemainingMilliseconds(
  elapsedMilliseconds: number,
  intervalSeconds: number,
): number {
  return getMillisecondsUntilNextBeep(elapsedMilliseconds, intervalSeconds);
}

export function formatElapsedTime(milliseconds: number): string {
  const safeMilliseconds = Math.max(0, Number.isFinite(milliseconds) ? milliseconds : 0);
  const totalSeconds = Math.floor(safeMilliseconds / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const centiseconds = Math.floor((safeMilliseconds % 1_000) / 10);

  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}:${String(centiseconds).padStart(2, "0")}`;
}
