export type ZoomPresetKey = "0.5" | "1" | "3";

export type LensPresetMap = Partial<Record<ZoomPresetKey, string>>;

export interface DetectedCameraLens {
  deviceId: string;
  label: string;
  rawLabel: string;
  isFront: boolean;
  isLikelyUltraWide: boolean;
  isLikelyTelephoto: boolean;
}

export interface CameraStreamCapabilities {
  width: number;
  height: number;
  minZoom: number | null;
  maxZoom: number | null;
  currentZoom: number | null;
}

const LENS_PRESET_STORAGE_KEY = "emomcam.lensMap.v1";

export function loadLensPresetMap(): LensPresetMap {
  try {
    if (typeof window === "undefined" || !window.localStorage) return {};
    const raw = window.localStorage.getItem(LENS_PRESET_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clean: LensPresetMap = {};
    for (const key of ["0.5", "1", "3"] as const) {
      if (typeof parsed[key] === "string" && parsed[key].length > 0) {
        clean[key] = parsed[key];
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveLensPresetMap(map: LensPresetMap): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    const hasEntries = Object.values(map).some(
      (value) => typeof value === "string" && value.length > 0,
    );
    if (!hasEntries) {
      window.localStorage.removeItem(LENS_PRESET_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LENS_PRESET_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore private-mode or quota storage errors.
  }
}

export function clearLensPresetMap(): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.removeItem(LENS_PRESET_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function formatCameraLensLabel(rawLabel: string, rearIndex: number): string {
  const trimmed = rawLabel.trim();
  if (/ultra[\s-]?wide|0\.5x/i.test(trimmed)) {
    return `Lens ${rearIndex + 1} · Ultra-Wide`;
  }
  if (/tele|telephoto|periscope|3x|5x|10x/i.test(trimmed)) {
    return `Lens ${rearIndex + 1} · Telephoto`;
  }
  if (/wide/i.test(trimmed) && !/ultra/i.test(trimmed)) {
    return `Lens ${rearIndex + 1} · Wide`;
  }
  if (/camera2\s*(\d+)/i.test(trimmed)) {
    const camMatch = trimmed.match(/camera2\s*(\d+)/i);
    const camNumber = camMatch?.[1];
    return camNumber === "0"
      ? `Lens ${rearIndex + 1} · Main`
      : `Lens ${rearIndex + 1} · Cam ${camNumber}`;
  }
  if (trimmed.length > 0) {
    return `Lens ${rearIndex + 1} · ${trimmed}`;
  }
  return `Lens ${rearIndex + 1}`;
}

export function filterRearCameraLenses(devices: MediaDeviceInfo[]): DetectedCameraLens[] {
  const videoInputs = devices.filter((device) => device.kind === "videoinput" && device.deviceId);
  const nonFront = videoInputs.filter(
    (device) => !/front|user|selfie|facetime|facing front/i.test(device.label),
  );
  const candidates = nonFront.length > 0 ? nonFront : videoInputs;

  return candidates.map((device, index) => ({
    deviceId: device.deviceId,
    label: formatCameraLensLabel(device.label, index),
    rawLabel: device.label,
    isFront: /front|user|selfie|facetime|facing front/i.test(device.label),
    isLikelyUltraWide: /ultra[\s-]?wide|0\.5x/i.test(device.label),
    isLikelyTelephoto: /tele|telephoto|periscope|3x|5x/i.test(device.label),
  }));
}

export function resolveRearLensForZoom(
  lenses: DetectedCameraLens[],
  currentDeviceId: string | null,
  presetMap: LensPresetMap,
  zoomLevel: 0.5 | 1 | 3,
): string | null {
  const key = String(zoomLevel) as ZoomPresetKey;
  const boundDeviceId = presetMap[key];
  if (boundDeviceId && lenses.some((lens) => lens.deviceId === boundDeviceId)) {
    return boundDeviceId;
  }

  if (zoomLevel === 0.5) {
    const ultraWide = lenses.find((lens) => lens.isLikelyUltraWide);
    if (ultraWide) return ultraWide.deviceId;
  }

  if (zoomLevel === 3) {
    const telephoto = lenses.find((lens) => lens.isLikelyTelephoto);
    if (telephoto) return telephoto.deviceId;
  }

  if (zoomLevel === 1) {
    const boundOne = presetMap["1"];
    if (boundOne && lenses.some((lens) => lens.deviceId === boundOne)) {
      return boundOne;
    }
    const boundHalf = presetMap["0.5"];
    const boundThree = presetMap["3"];
    if (
      currentDeviceId &&
      (currentDeviceId === boundHalf || currentDeviceId === boundThree) &&
      lenses.length > 0
    ) {
      const defaultMain =
        lenses.find((lens) => !lens.isLikelyUltraWide && !lens.isLikelyTelephoto) ?? lenses[0];
      return defaultMain?.deviceId ?? null;
    }
  }

  return null;
}

export function readTrackCapabilities(
  track: MediaStreamTrack | undefined,
): CameraStreamCapabilities {
  if (!track) {
    return { width: 0, height: 0, minZoom: null, maxZoom: null, currentZoom: null };
  }

  const settings =
    typeof track.getSettings === "function"
      ? (track.getSettings() as MediaTrackSettings & { zoom?: number })
      : null;
  const caps =
    typeof track.getCapabilities === "function"
      ? (track.getCapabilities() as MediaTrackCapabilities & {
          zoom?: { min?: number; max?: number };
        })
      : null;

  return {
    width: typeof settings?.width === "number" ? settings.width : 0,
    height: typeof settings?.height === "number" ? settings.height : 0,
    minZoom: typeof caps?.zoom?.min === "number" ? caps.zoom.min : null,
    maxZoom: typeof caps?.zoom?.max === "number" ? caps.zoom.max : null,
    currentZoom: typeof settings?.zoom === "number" ? settings.zoom : null,
  };
}

export function formatCapabilitySummary(caps: CameraStreamCapabilities): string {
  const maxDim = Math.max(caps.width, caps.height);
  const resTag =
    maxDim >= 3200 ? "4K" : maxDim >= 1900 ? "1080p" : maxDim >= 1200 ? "720p" : "Camera";

  if (caps.minZoom !== null && caps.maxZoom !== null && caps.maxZoom > caps.minZoom) {
    const minStr = Number(caps.minZoom.toFixed(1));
    const maxStr = Number(caps.maxZoom.toFixed(1));
    return `${resTag} · ${minStr}×–${maxStr}×`;
  }

  return `${resTag} · Fixed 1×`;
}

export async function upgradeTrackToMaxPortraitResolution(track: MediaStreamTrack): Promise<void> {
  if (typeof track.getCapabilities !== "function" || typeof track.applyConstraints !== "function") {
    return;
  }

  const caps = track.getCapabilities() as MediaTrackCapabilities & {
    width?: { min?: number; max?: number };
    height?: { min?: number; max?: number };
  };
  const settings = typeof track.getSettings === "function" ? track.getSettings() : null;
  const currentWidth = settings?.width ?? 0;
  const currentHeight = settings?.height ?? 0;
  const maxWidth = caps.width?.max ?? 0;
  const maxHeight = caps.height?.max ?? 0;

  if (maxWidth <= 0 || maxHeight <= 0) return;

  // Prefer UHD 4K (up to 3840 on long edge) to preserve crisp detail under 3x zoom.
  const isPortraitStream = currentHeight >= currentWidth || maxHeight >= maxWidth;
  const targetWidth = isPortraitStream ? Math.min(maxWidth, 2160) : Math.min(maxWidth, 3840);
  const targetHeight = isPortraitStream ? Math.min(maxHeight, 3840) : Math.min(maxHeight, 2160);

  if (targetWidth <= currentWidth && targetHeight <= currentHeight) {
    return;
  }

  try {
    await track.applyConstraints({
      width: { ideal: targetWidth },
      height: { ideal: targetHeight },
    });
  } catch {
    // Keep existing stream resolution if constraint cannot be updated live.
  }
}
