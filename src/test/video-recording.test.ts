import { describe, expect, it, vi } from "vitest";

import {
  createMediaRecorderWithFallback,
  finalizeRecordingBlob,
  injectWebmDuration,
  normalizeRecordingMimeType,
  selectRecordingMimeType,
} from "@/lib/video-recording";

describe("MP4 recording selection and finalization", () => {
  it("selects H.264/AAC MP4 ahead of WebM whenever supported", () => {
    const supportedAll = () => true;
    expect(selectRecordingMimeType(supportedAll)).toBe("video/mp4;codecs=avc1.42E01E,mp4a.40.2");

    const supportedChromeDesktop = (type: string) =>
      type === "video/mp4;codecs=vp9,opus" ||
      type === "video/mp4" ||
      type === "video/webm;codecs=vp8,opus";
    expect(selectRecordingMimeType(supportedChromeDesktop)).toBe("video/mp4;codecs=vp9,opus");

    const webmOnly = (type: string) => type.startsWith("video/webm");
    expect(selectRecordingMimeType(webmOnly)).toBe("video/webm;codecs=vp8,opus");
  });

  it("normalizes codec-suffixed MIME types to clean container MIME and mp4 extension", () => {
    expect(normalizeRecordingMimeType("video/mp4;codecs=avc1.42E01E,mp4a.40.2")).toEqual({
      containerMimeType: "video/mp4",
      fileExtension: "mp4",
    });

    expect(normalizeRecordingMimeType("", "video/mp4;codecs=vp9,opus")).toEqual({
      containerMimeType: "video/mp4",
      fileExtension: "mp4",
    });

    expect(normalizeRecordingMimeType("video/webm;codecs=vp8,opus")).toEqual({
      containerMimeType: "video/webm",
      fileExtension: "webm",
    });
  });

  it("falls back cleanly when MediaRecorder rejects bitrate options", () => {
    const ctorCalls: unknown[] = [];
    class FallbackRecorder {
      constructor(_stream: MediaStream, options?: MediaRecorderOptions) {
        ctorCalls.push(options);
        if (options && "videoBitsPerSecond" in options) {
          throw new Error("Unsupported bitrate option");
        }
      }
    }

    vi.stubGlobal("MediaRecorder", FallbackRecorder);
    createMediaRecorderWithFallback({} as MediaStream, "video/mp4;codecs=avc1,mp4a.40.2");

    expect(ctorCalls).toEqual([
      {
        mimeType: "video/mp4;codecs=avc1,mp4a.40.2",
        videoBitsPerSecond: 6_000_000,
        audioBitsPerSecond: 128_000,
      },
      { mimeType: "video/mp4;codecs=avc1,mp4a.40.2" },
    ]);

    vi.unstubAllGlobals();
  });

  it("injects an EBML Duration element when legacy WebM lacks duration metadata", async () => {
    // Minimal EBML + Info (size 7: TimecodeScale 0x2AD7B1 0x83 0x0F4240 = 7 bytes)
    const sampleWebm = new Uint8Array([
      0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x86, 0x81, 0x01, 0x15, 0x49, 0xa9, 0x66, 0x87, 0x2a,
      0xd7, 0xb1, 0x83, 0x0f, 0x42, 0x40,
    ]);

    const patched = injectWebmDuration(sampleWebm, 5_250);
    expect(patched).not.toBeNull();
    expect(patched![13]).toBe(0x80 | (7 + 11)); // Info size updated from 7 to 18
    expect(patched![14]).toBe(0x44);
    expect(patched![15]).toBe(0x89);
    expect(patched![16]).toBe(0x88);
    const view = new DataView(patched!.buffer);
    expect(view.getFloat64(17, false)).toBe(5_250);

    // MP4 blobs pass through untouched
    const mp4Blob = await finalizeRecordingBlob(
      [new Blob([new Uint8Array([0x00, 0x00, 0x00, 0x18])])],
      "video/mp4",
      5_250,
    );
    expect(mp4Blob.type).toBe("video/mp4");
    expect(mp4Blob.size).toBe(4);
  });
});
