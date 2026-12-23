import { describe, expect, it, vi } from "vitest";

import { computePortraitZoomDrawRect, drawRecordingOverlay } from "@/lib/video-renderer";

describe("video portrait zoom and overlay renderer", () => {
  it("keeps 0.5x and 1x at crisp 1.0x cover fill in 9:16 portrait without upscaling 1x", () => {
    const halfPortrait = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 0.5, 1);
    const normalPortrait = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 1, 1);
    expect(halfPortrait).toEqual({
      drawX: 0,
      drawY: 0,
      drawnWidth: 1080,
      drawnHeight: 1920,
    });
    expect(normalPortrait).toEqual({
      drawX: 0,
      drawY: 0,
      drawnWidth: 1080,
      drawnHeight: 1920,
    });

    const normalLandscape = computePortraitZoomDrawRect(1080, 1920, 1920, 1080, 1, 1);
    expect(normalLandscape.drawnHeight).toBe(1920);
    expect(normalLandscape.drawnWidth).toBeGreaterThan(1080);
    expect(normalLandscape.drawY).toBe(0);
    expect(normalLandscape.drawX).toBeLessThan(0);
  });

  it("keeps 0.5x and 1x at full 1.0x sensor fill when optical ultra-wide zoom is active", () => {
    const opticalWide = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 0.5, 0.5);
    const opticalNormal = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 1, 1);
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

  it("scales 3x zoom accurately with optical zoom first and 4K digital remainder", () => {
    const digitalOnly = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 3, 1);
    expect(digitalOnly).toEqual({
      drawX: -1080,
      drawY: -1920,
      drawnWidth: 3240,
      drawnHeight: 5760,
    });

    const hybridZoom = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 3, 2);
    expect(hybridZoom).toEqual({
      drawX: -270,
      drawY: -480,
      drawnWidth: 1620,
      drawnHeight: 2880,
    });

    const nativeOptical3x = computePortraitZoomDrawRect(1080, 1920, 1080, 1920, 3, 3);
    expect(nativeOptical3x).toEqual({
      drawX: 0,
      drawY: 0,
      drawnWidth: 1080,
      drawnHeight: 1920,
    });
  });

  it("burns the timer overlay in the upper left with NEXT below the time and a lower-right EMOMCAM logo", () => {
    const runOverlayCase = (timerDisplayMode: "total" | "rounds") => {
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
          timerDisplayMode,
          beepsEnabled: true,
        },
        {
          overlayFill: "rgba(19, 22, 29, 0.86)",
          foreground: "#f9faf6",
          accent: "#a5f046",
        },
      );

      return { overlayCard: boxCalls[0], textCalls };
    };

    const totalRun = runOverlayCase("total");
    expect(totalRun.overlayCard).toBeDefined();
    expect(totalRun.overlayCard!.x).toBeLessThan(1080 * 0.1);
    expect(totalRun.overlayCard!.y).toBeLessThan(1920 * 0.1);
    expect(totalRun.overlayCard!.w).toBeLessThan(1080 * 0.6);

    const totalLabel = totalRun.textCalls.find((c) => c.text === "TOTAL TIME");
    const totalDigits = totalRun.textCalls.find((c) => c.text === "00:15:25");
    const nextLine = totalRun.textCalls.find((c) => c.text.startsWith("NEXT "));
    expect(totalLabel).toBeDefined();
    expect(totalDigits).toBeDefined();
    expect(nextLine).toBeDefined();
    expect(totalDigits!.y).toBeGreaterThan(totalLabel!.y);
    expect(nextLine!.y).toBeGreaterThan(totalDigits!.y);

    const roundsRun = runOverlayCase("rounds");
    const roundLabel = roundsRun.textCalls.find((c) => c.text === "ROUND 2");
    const roundDigits = roundsRun.textCalls.find((c) => c.text === "00:14:75");
    const roundTotalLine = roundsRun.textCalls.find((c) => c.text === "TOTAL 00:15:25");
    const emomText = roundsRun.textCalls.find((c) => c.text === "EMOM");
    const camText = roundsRun.textCalls.find((c) => c.text === "CAM");

    expect(roundLabel).toBeDefined();
    expect(roundDigits).toBeDefined();
    expect(roundTotalLine).toBeDefined();
    expect(roundTotalLine!.y).toBeGreaterThan(roundDigits!.y);
    expect(emomText).toBeDefined();
    expect(camText).toBeDefined();
    expect(emomText!.y).toBeGreaterThan(1920 * 0.9);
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
