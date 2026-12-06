import { describe, expect, it, vi } from "vitest";

import { computePortraitZoomDrawRect, drawRecordingOverlay } from "@/lib/video-renderer";

describe("video portrait zoom and overlay renderer", () => {
  it("zooms out visibly on 0.5x in full 9:16 portrait when no hardware ultra-wide lens is available", () => {
    const zoomOutPortrait = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 0.5, 1, false);
    const normalPortrait = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 1, 1, false);
    expect(zoomOutPortrait).toEqual({
      drawX: 0,
      drawY: 0,
      drawnWidth: 1080,
      drawnHeight: 1920,
    });
    expect(normalPortrait.drawnWidth).toBeGreaterThan(zoomOutPortrait.drawnWidth);
    expect(normalPortrait.drawnHeight).toBeGreaterThan(zoomOutPortrait.drawnHeight);

    const zoomOutLandscape = computePortraitZoomDrawRect(1080, 1920, 1920, 1080, 0.5, 1, false);
    const normalLandscape = computePortraitZoomDrawRect(1080, 1920, 1920, 1080, 1, 1, false);
    expect(zoomOutLandscape.drawnHeight).toBe(1920);
    expect(zoomOutLandscape.drawnWidth).toBeGreaterThanOrEqual(1080);
    expect(zoomOutLandscape.drawY).toBe(0);
    expect(zoomOutLandscape.drawX).toBeLessThan(0);
    expect(normalLandscape.drawnHeight).toBeGreaterThan(zoomOutLandscape.drawnHeight);
  });

  it("keeps 0.5x and 1x at full 1.0x sensor fill when optical ultra-wide zoom is active", () => {
    const opticalWide = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 0.5, 0.5, true);
    const opticalNormal = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 1, 1, true);
    expect(opticalWide).toEqual({
      drawX: 0,
      drawY: 0,
      drawnWidth: 1080,
      drawnHeight: 1920,
    });
    expect(opticalNormal).toEqual({
      drawX: 0,
      drawY: 0,
      drawnWidth: 1080,
      drawnHeight: 1920,
    });
  });

  it("scales 3x zoom accurately with and without hardware zoom", () => {
    const digitalOnly = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 3, 1, false);
    expect(digitalOnly).toEqual({
      drawX: -1080,
      drawY: -1920,
      drawnWidth: 3240,
      drawnHeight: 5760,
    });

    const hybridZoom = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 3, 2, false);
    expect(hybridZoom).toEqual({
      drawX: -270,
      drawY: -480,
      drawnWidth: 1620,
      drawnHeight: 2880,
    });
  });

  it("burns the time overlay and a small lower-right EMOMCAM logo onto the final video canvas", () => {
    const textCalls: Array<{ text: string; x: number; y: number }> = [];
    const boxCalls: Array<{ x: number; y: number; w: number; h: number }> = [];

    const mockCtx = {
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      font: "",
      textAlign: "left",
      textBaseline: "alphabetic",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetY: 0,
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
        boxCalls.push({ x, y, w, h });
      }),
      roundRect: vi.fn((x: number, y: number, w: number, h: number) => {
        if (w > 200) {
          boxCalls.push({ x, y, w, h });
        }
      }),
      measureText: vi.fn((text: string) => ({ width: text.length * 16 })),
      fillText: vi.fn((text: string, x: number, y: number) => {
        textCalls.push({ text, x, y });
      }),
    } as unknown as CanvasRenderingContext2D;

    drawRecordingOverlay(
      mockCtx,
      1080,
      1920,
      {
        phase: "recording",
        elapsedMilliseconds: 15_250,
        intervalSeconds: 15,
        countdownRemaining: 10,
        timerDisplayMode: "rounds",
        beepsEnabled: true,
      },
      {
        overlayFill: "rgba(19, 22, 29, 0.86)",
        foreground: "#f9faf6",
        accent: "#a5f046",
      },
    );

    const overlayCard = boxCalls[0];
    expect(overlayCard).toBeDefined();

    const roundLabel = textCalls.find((c) => c.text === "ROUND 2");
    const timerDigits = textCalls.find((c) => c.text === "00:14:75");
    const emomText = textCalls.find((c) => c.text === "EMOM");
    const camText = textCalls.find((c) => c.text === "CAM");

    expect(roundLabel).toBeDefined();
    expect(timerDigits).toBeDefined();
    expect(emomText).toBeDefined();
    expect(camText).toBeDefined();

    // Logo sits on the lower right underneath the time overlay card
    const cardBottom = overlayCard!.y + overlayCard!.h;
    expect(emomText!.y).toBeGreaterThan(cardBottom);
    expect(camText!.y).toBeGreaterThan(cardBottom);
    expect(emomText!.x).toBeGreaterThan(1080 * 0.75);
    expect(camText!.x).toBeGreaterThan(emomText!.x);
  });

  it("skips burning the overlay during ready preview before recording", () => {
    const fillText = vi.fn();
    const mockCtx = {
      fillText,
    } as unknown as CanvasRenderingContext2D;

    drawRecordingOverlay(
      mockCtx,
      1080,
      1920,
      {
        phase: "ready",
        elapsedMilliseconds: 0,
        intervalSeconds: 60,
        countdownRemaining: 10,
        timerDisplayMode: "total",
        beepsEnabled: true,
      },
      {
        overlayFill: "rgba(19, 22, 29, 0.86)",
        foreground: "#f9faf6",
        accent: "#a5f046",
      },
    );

    expect(fillText).not.toHaveBeenCalled();
  });
});
