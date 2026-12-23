export const PREFERRED_RECORDING_MIME_TYPES = [
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4;codecs=avc1.4d002a,mp4a.40.2",
  "video/mp4;codecs=avc1.640028,mp4a.40.2",
  "video/mp4;codecs=avc1,mp4a.40.2",
  "video/mp4;codecs=h264,aac",
  "video/mp4;codecs=avc1.42E01E,opus",
  "video/mp4;codecs=avc1,opus",
  "video/mp4;codecs=avc1",
  "video/mp4;codecs=vp9,opus",
  "video/mp4",
  "video/webm;codecs=vp8,opus",
  "video/webm;codecs=vp9,opus",
  "video/webm",
] as const;

export function selectRecordingMimeType(
  isTypeSupported?: (mimeType: string) => boolean,
): string | undefined {
  if (typeof isTypeSupported !== "function") {
    return undefined;
  }

  return PREFERRED_RECORDING_MIME_TYPES.find((type) => {
    try {
      return isTypeSupported(type);
    } catch {
      return false;
    }
  });
}

export function normalizeRecordingMimeType(
  recorderMimeType: string | undefined,
  selectedMimeType?: string,
): { containerMimeType: string; fileExtension: "mp4" | "webm" } {
  const raw = (recorderMimeType || selectedMimeType || "video/mp4").trim().toLowerCase();
  const isWebm = raw.includes("webm") && !raw.includes("mp4");
  if (isWebm) {
    return { containerMimeType: "video/webm", fileExtension: "webm" };
  }
  return { containerMimeType: "video/mp4", fileExtension: "mp4" };
}

export type VideoBitratePreset = "standard" | "high";

export const VIDEO_BITRATE_BY_PRESET: Record<VideoBitratePreset, number> = {
  standard: 3_000_000,
  high: 6_000_000,
};

export function createMediaRecorderWithFallback(
  stream: MediaStream,
  selectedMimeType?: string,
  videoBitsPerSecond = 6_000_000,
): MediaRecorder {
  if (selectedMimeType) {
    try {
      return new MediaRecorder(stream, {
        mimeType: selectedMimeType,
        videoBitsPerSecond,
        audioBitsPerSecond: 128_000,
      });
    } catch {
      try {
        return new MediaRecorder(stream, { mimeType: selectedMimeType });
      } catch {
        // Fall through to browser default MediaRecorder configuration.
      }
    }
  }
  return new MediaRecorder(stream);
}

// Injects an EBML Duration element into a WebM Info section when MediaRecorder
// omits duration (e.g. legacy browsers that lack native MP4 support) so players
// do not show 00:00.
export async function finalizeRecordingBlob(
  chunks: Blob[],
  containerMimeType: string,
  durationMilliseconds: number,
): Promise<Blob> {
  const rawBlob = new Blob(chunks, { type: containerMimeType });
  if (containerMimeType !== "video/webm" || durationMilliseconds <= 0 || rawBlob.size === 0) {
    return rawBlob;
  }

  const buffer = await rawBlob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const patched = injectWebmDuration(bytes, durationMilliseconds);
  if (!patched) {
    return rawBlob;
  }
  return new Blob([patched.buffer as ArrayBuffer], { type: containerMimeType });
}

function readVintLength(byte: number): number {
  for (let len = 1; len <= 8; len++) {
    if (byte & (1 << (8 - len))) return len;
  }
  return 1;
}

export function injectWebmDuration(
  bytes: Uint8Array,
  durationMilliseconds: number,
): Uint8Array | null {
  // Locate Info element ID (0x15 0x49 0xA9 0x66) in the first 4 KB
  const searchLimit = Math.min(bytes.length - 4, 4_096);
  let infoOffset = -1;
  for (let i = 0; i < searchLimit; i++) {
    if (
      bytes[i] === 0x15 &&
      bytes[i + 1] === 0x49 &&
      bytes[i + 2] === 0xa9 &&
      bytes[i + 3] === 0x66
    ) {
      infoOffset = i;
      break;
    }
  }
  if (infoOffset < 0) return null;

  const infoSizeOffset = infoOffset + 4;
  if (infoSizeOffset >= bytes.length) return null;
  const firstVintByte = bytes[infoSizeOffset];
  if (firstVintByte === undefined) return null;
  const vintLen = readVintLength(firstVintByte);
  if (infoSizeOffset + vintLen > bytes.length) return null;

  let infoSize = firstVintByte & ((1 << (8 - vintLen)) - 1);
  for (let k = 1; k < vintLen; k++) {
    infoSize = infoSize * 256 + (bytes[infoSizeOffset + k] ?? 0);
  }
  const allOnes = Math.pow(2, 7 * vintLen) - 1;
  if (infoSize === 0 || infoSize === allOnes) return null;

  const infoDataStart = infoSizeOffset + vintLen;
  const infoDataEnd = Math.min(bytes.length, infoDataStart + infoSize);

  // Check if Duration element (0x44 0x89) already exists inside Info
  for (let i = infoDataStart; i < infoDataEnd - 2; i++) {
    if (bytes[i] === 0x44 && bytes[i + 1] === 0x89) {
      return null;
    }
  }

  // Only patch if new Info size still fits within the same VINT byte width
  const durationElementSize = 11; // 2-byte ID (0x44 0x89) + 1-byte size (0x88) + 8-byte float64
  const nextInfoSize = infoSize + durationElementSize;
  const maxForVint = Math.pow(2, 7 * vintLen) - 2;
  if (nextInfoSize > maxForVint) return null;

  // Build Duration element (default TimecodeScale in MediaRecorder WebM is 1,000,000 ns = 1 ms)
  const durationElem = new Uint8Array(durationElementSize);
  durationElem[0] = 0x44;
  durationElem[1] = 0x89;
  durationElem[2] = 0x88;
  const view = new DataView(durationElem.buffer);
  view.setFloat64(3, durationMilliseconds, false);

  const out = new Uint8Array(bytes.length + durationElementSize);
  out.set(bytes.subarray(0, infoDataStart), 0);
  out.set(durationElem, infoDataStart);
  out.set(bytes.subarray(infoDataStart), infoDataStart + durationElementSize);

  // Update Info VINT size
  let encoded = nextInfoSize;
  for (let k = vintLen - 1; k >= 0; k--) {
    out[infoSizeOffset + k] = encoded & 0xff;
    encoded = Math.floor(encoded / 256);
  }
  out[infoSizeOffset] = (out[infoSizeOffset] ?? 0) | (1 << (8 - vintLen));

  return out;
}
