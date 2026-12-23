import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyCameraZoom,
  clearLensPresetMap,
  filterRearCameraLenses,
  formatCameraLensLabel,
  formatCapabilitySummary,
  loadLensPresetMap,
  readTrackCapabilities,
  resolveRearLensForZoom,
  saveLensPresetMap,
  upgradeTrackToMaxPortraitResolution,
} from "@/lib/camera-lenses";

function createVideoDevice(deviceId: string, label: string): MediaDeviceInfo {
  return {
    deviceId,
    groupId: "group-1",
    kind: "videoinput",
    label,
    toJSON: () => ({}),
  };
}

describe("camera lens detection and resolution helpers", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("filters rear cameras and labels Android camera2 and labeled lenses cleanly", () => {
    const lenses = filterRearCameraLenses([
      createVideoDevice("front-1", "camera2 1, facing front"),
      createVideoDevice("rear-0", "camera2 0, facing back"),
      createVideoDevice("rear-2", "camera2 2, facing back"),
      createVideoDevice("rear-uw", "Back Ultra-Wide camera"),
    ]);

    expect(lenses).toHaveLength(3);
    expect(lenses[0]?.label).toBe("Lens 1 · Main");
    expect(lenses[1]?.label).toBe("Lens 2 · Cam 2");
    expect(lenses[2]?.isLikelyUltraWide).toBe(true);
    expect(formatCameraLensLabel("Telephoto 3x", 2)).toBe("Lens 3 · Telephoto");
  });

  it("persists and resolves bound rear lenses across 0.5x, 1x, and 3x", () => {
    const lenses = filterRearCameraLenses([
      createVideoDevice("cam-0", "camera2 0, facing back"),
      createVideoDevice("cam-2", "camera2 2, facing back"),
      createVideoDevice("cam-3", "camera2 3, facing back"),
    ]);

    saveLensPresetMap({ "0.5": "cam-2", "3": "cam-3" });
    const loaded = loadLensPresetMap();
    expect(loaded).toEqual({ "0.5": "cam-2", "3": "cam-3" });

    expect(resolveRearLensForZoom(lenses, "cam-0", loaded, 0.5)).toBe("cam-2");
    expect(resolveRearLensForZoom(lenses, "cam-2", loaded, 1)).toBe("cam-0");
    expect(resolveRearLensForZoom(lenses, "cam-0", loaded, 3)).toBe("cam-3");

    clearLensPresetMap();
    expect(loadLensPresetMap()).toEqual({});
  });

  it("switches back to the main lens after an automatically detected ultra-wide", () => {
    const lenses = filterRearCameraLenses([
      createVideoDevice("rear-0", "Back Wide Camera"),
      createVideoDevice("rear-2", "Back 0,5× Camera"),
    ]);
    expect(resolveRearLensForZoom(lenses, "rear-0", {}, 0.5)).toBe("rear-2");
    expect(resolveRearLensForZoom(lenses, "rear-2", {}, 1)).toBe("rear-0");
  });

  it("preserves capture resolution and does not assume that ignored zoom took effect", async () => {
    const applyConstraints = vi.fn().mockResolvedValue(undefined);
    const track = {
      getSettings: () => ({ zoom: 1 }),
      getConstraints: () => ({ width: { ideal: 2160 }, height: { ideal: 3840 } }),
      applyConstraints,
    } as unknown as MediaStreamTrack;
    expect(await applyCameraZoom(track, 0.5)).toBe(1);
    expect(applyConstraints).toHaveBeenNthCalledWith(1, {
      width: { ideal: 2160 }, height: { ideal: 3840 }, advanced: [], zoom: { exact: 0.5 },
    });
    expect(applyConstraints).toHaveBeenNthCalledWith(2, {
      width: { ideal: 2160 }, height: { ideal: 3840 }, advanced: [{ zoom: 0.5 }],
    });
  });

  it("summarizes track capabilities and upgrades portrait streams up to 4K", async () => {
    const applyConstraints = vi.fn().mockResolvedValue(undefined);
    const track = {
      getSettings: () => ({ width: 1080, height: 1920, zoom: 1 }),
      getCapabilities: () => ({
        width: { min: 320, max: 2160 },
        height: { min: 240, max: 3840 },
        zoom: { min: 0.5, max: 10 },
      }),
      applyConstraints,
    } as unknown as MediaStreamTrack;

    const summary = formatCapabilitySummary(readTrackCapabilities(track));
    expect(summary).toBe("1080p · 0.5×–10×");

    await upgradeTrackToMaxPortraitResolution(track);
    expect(applyConstraints).toHaveBeenCalledWith({
      width: { ideal: 2160 },
      height: { ideal: 3840 },
    });

    expect(
      formatCapabilitySummary({
        width: 2160,
        height: 3840,
        minZoom: 1,
        maxZoom: 1,
        currentZoom: 1,
      }),
    ).toBe("4K · Fixed 1×");
  });

  it("handles Android landscape sensor capabilities without downgrading to a square aspect ratio", async () => {
    const applyLandscape = vi.fn().mockResolvedValue(undefined);
    const landscapeCapsTrack = {
      getSettings: () => ({ width: 480, height: 640 }),
      getCapabilities: () => ({
        width: { min: 320, max: 3840 },
        height: { min: 240, max: 2160 },
      }),
      applyConstraints: applyLandscape,
    } as unknown as MediaStreamTrack;

    await upgradeTrackToMaxPortraitResolution(landscapeCapsTrack);
    expect(applyLandscape).toHaveBeenCalledWith({
      width: { ideal: 3840 },
      height: { ideal: 2160 },
    });

    const applyAlready4k = vi.fn();
    const already4kTrack = {
      getSettings: () => ({ width: 2160, height: 3840 }),
      getCapabilities: () => ({
        width: { min: 320, max: 3840 },
        height: { min: 240, max: 2160 },
      }),
      applyConstraints: applyAlready4k,
    } as unknown as MediaStreamTrack;

    await upgradeTrackToMaxPortraitResolution(already4kTrack);
    expect(applyAlready4k).not.toHaveBeenCalled();
  });
});
