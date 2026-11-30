import { describe, expect, it } from "vitest";

import { formatElapsedTime, getBeepIndex, getMillisecondsUntilNextBeep } from "@/lib/workout-timer";

describe("workout interval timing", () => {
  it("beeps exactly once on each one-minute mark, not before it", () => {
    expect(getBeepIndex(59_999, 1)).toBe(0);
    expect(getBeepIndex(60_000, 1)).toBe(1);
    expect(getBeepIndex(120_000, 1)).toBe(2);
  });

  it("counts down to the next configured interval", () => {
    expect(getMillisecondsUntilNextBeep(0, 1)).toBe(60_000);
    expect(getMillisecondsUntilNextBeep(95_000, 2)).toBe(25_000);
  });

  it("formats recorded time in minutes and seconds", () => {
    expect(formatElapsedTime(65_000)).toBe("01:05");
  });
});