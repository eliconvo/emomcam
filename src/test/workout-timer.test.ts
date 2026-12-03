import { describe, expect, it } from "vitest";

import {
  formatElapsedTime,
  getBeepIndex,
  getMillisecondsUntilNextBeep,
  SUGGESTED_INTERVALS_SECONDS,
} from "@/lib/workout-timer";

describe("workout interval timing", () => {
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

  it("formats recorded time in minutes, seconds, and hundredths", () => {
    expect(formatElapsedTime(65_678)).toBe("01:05:67");
    expect(formatElapsedTime(0)).toBe("00:00:00");
  });

  it("suggests the requested 15, 20, 30, and 60 second intervals", () => {
    expect(SUGGESTED_INTERVALS_SECONDS).toEqual([15, 20, 30, 60]);
  });
});