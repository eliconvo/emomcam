import { describe, expect, it } from "vitest";

import {
  COUNTDOWN_DURATION_SECONDS,
  formatElapsedTime,
  getCountdownRemainingSeconds,
  getBeepIndex,
  getMillisecondsUntilNextBeep,
  getRoundNumber,
  getRoundRemainingMilliseconds,
  getWorkRestStatus,
  isTargetRoundsComplete,
  SUGGESTED_INTERVALS_SECONDS,
} from "@/lib/workout-timer";

describe("workout interval timing", () => {
  it("counts down from ten seconds to the timer start", () => {
    expect(COUNTDOWN_DURATION_SECONDS).toBe(10);
    expect(getCountdownRemainingSeconds(0)).toBe(10);
    expect(getCountdownRemainingSeconds(999)).toBe(10);
    expect(getCountdownRemainingSeconds(1_000)).toBe(9);
    expect(getCountdownRemainingSeconds(9_000)).toBe(1);
    expect(getCountdownRemainingSeconds(10_000)).toBe(0);
  });

  it("supports one-second cues and beeps on exact interval marks", () => {
    expect(getBeepIndex(999, 1)).toBe(0);
    expect(getBeepIndex(1_000, 1)).toBe(1);
    expect(getBeepIndex(2_000, 1)).toBe(2);
    expect(getBeepIndex(59_999, 60)).toBe(0);
    expect(getBeepIndex(60_000, 60)).toBe(1);
  });

  it("counts down to the next configured interval", () => {
    expect(getMillisecondsUntilNextBeep(0, 60)).toBe(60_000);
    expect(getMillisecondsUntilNextBeep(95_000, 120)).toBe(25_000);
    expect(getMillisecondsUntilNextBeep(2_500, 3)).toBe(500);
  });

  it("tracks current round number and per-round remaining timer", () => {
    expect(getRoundNumber(0, 15)).toBe(1);
    expect(getRoundRemainingMilliseconds(0, 15)).toBe(15_000);
    expect(getRoundNumber(14_500, 15)).toBe(1);
    expect(getRoundRemainingMilliseconds(14_500, 15)).toBe(500);

    expect(getRoundNumber(15_000, 15)).toBe(2);
    expect(getRoundRemainingMilliseconds(15_000, 15)).toBe(15_000);
    expect(getRoundNumber(29_999, 15)).toBe(2);
    expect(getRoundRemainingMilliseconds(29_999, 15)).toBe(1);
  });

  it("formats recorded time in minutes, seconds, and hundredths", () => {
    expect(formatElapsedTime(65_678)).toBe("01:05:67");
    expect(formatElapsedTime(0)).toBe("00:00:00");
  });

  it("suggests the requested 15, 20, 30, and 60 second intervals", () => {
    expect(SUGGESTED_INTERVALS_SECONDS).toEqual([15, 20, 30, 60]);
  });

  it("tracks work/rest intervals and target round completion", () => {
    expect(getWorkRestStatus(0, 40, 20)).toEqual({
      phase: "work",
      round: 1,
      remainingMs: 40_000,
      phaseTotalMs: 40_000,
    });
    expect(getWorkRestStatus(45_000, 40, 20)).toEqual({
      phase: "rest",
      round: 1,
      remainingMs: 15_000,
      phaseTotalMs: 20_000,
    });
    expect(getWorkRestStatus(60_000, 40, 20)).toEqual({
      phase: "work",
      round: 2,
      remainingMs: 40_000,
      phaseTotalMs: 40_000,
    });
    expect(isTargetRoundsComplete(179_999, 60, 3)).toBe(false);
    expect(isTargetRoundsComplete(180_000, 60, 3)).toBe(true);
    expect(isTargetRoundsComplete(300_000, 60, null)).toBe(false);
  });
});
