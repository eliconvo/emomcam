import { describe, expect, it, vi } from "vitest";

import {
  AUDIO_CAPTURE_CONSTRAINTS,
  CUE_SOUNDS,
  createRecordingAudioMix,
  ensureRunningAudioContext,
  runWithResumedAudioContext,
  scheduleCountdownBeep,
  scheduleCueTone,
} from "@/lib/workout-audio";

function createFakeAudioParam() {
  return {
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
  };
}

describe("workout audio engine", () => {
  it("disables echoCancellation, noiseSuppression, and autoGainControl for Android speaker routing", () => {
    expect(AUDIO_CAPTURE_CONSTRAINTS).toEqual({
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    });
  });

  it("resumes a suspended AudioContext before playing a scheduled tone instead of dropping it", async () => {
    const playSpy = vi.fn();
    const mockState = {
      state: "suspended" as AudioContextState,
      resume: vi.fn().mockImplementation(async () => {
        mockState.state = "running";
      }),
    };
    const fakeContext = mockState as unknown as AudioContext;

    const scheduled = runWithResumedAudioContext(fakeContext, playSpy);
    expect(scheduled).toBe(true);
    expect(fakeContext.resume).toHaveBeenCalledTimes(1);

    await Promise.resolve();
    expect(playSpy).toHaveBeenCalledWith(fakeContext);
  });

  it("creates and resumes an interactive AudioContext via ensureRunningAudioContext", async () => {
    const resumeMock = vi.fn().mockImplementation(async function (this: { state: string }) {
      this.state = "running";
    });
    const ctorOptions: unknown[] = [];

    class FakeAudioContext {
      state = "suspended";
      resume = resumeMock;
      constructor(opts?: AudioContextOptions) {
        ctorOptions.push(opts);
      }
    }

    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      value: FakeAudioContext,
    });

    const context = await ensureRunningAudioContext(null);
    expect(ctorOptions[0]).toEqual({ latencyHint: "interactive" });
    expect(resumeMock).toHaveBeenCalledTimes(1);
    expect(context.state).toBe("running");
  });

  it("mixes keepalive carrier and zero-gain mic pull sink for Chromium MediaRecorder", () => {
    const constantConnect = vi.fn();
    const constantStop = vi.fn();
    const micConnect = vi.fn();
    const micDisconnect = vi.fn();
    const gainConnect = vi.fn();
    const gainDisconnect = vi.fn();
    const destTrackStop = vi.fn();
    const destinationNode = {
      stream: {
        getAudioTracks: () => [{ stop: destTrackStop }],
        getTracks: () => [{ stop: destTrackStop }],
      },
    };
    const speakerDestination = { id: "speakers" };
    const createdGains: Array<{
      gain: ReturnType<typeof createFakeAudioParam>;
      connect: typeof gainConnect;
    }> = [];

    const fakeContext = {
      currentTime: 0,
      destination: speakerDestination,
      createMediaStreamDestination: () => destinationNode,
      createConstantSource: () => ({
        offset: createFakeAudioParam(),
        connect: constantConnect,
        start: vi.fn(),
        stop: constantStop,
        disconnect: vi.fn(),
      }),
      createMediaStreamSource: () => ({
        connect: micConnect,
        disconnect: micDisconnect,
      }),
      createGain: () => {
        const gainNode = {
          gain: createFakeAudioParam(),
          connect: gainConnect,
          disconnect: gainDisconnect,
        };
        createdGains.push(gainNode);
        return gainNode;
      },
    } as unknown as AudioContext;

    Object.defineProperty(window, "MediaStream", {
      configurable: true,
      value: class FakeMediaStream {
        tracks: MediaStreamTrack[];
        constructor(tracks: MediaStreamTrack[]) {
          this.tracks = tracks;
        }
      },
    });

    const micTrack = { readyState: "live", enabled: false } as unknown as MediaStreamTrack;
    const mix = createRecordingAudioMix(fakeContext, [micTrack]);

    expect(micTrack.enabled).toBe(true);
    expect(constantConnect).toHaveBeenCalledWith(destinationNode);
    expect(constantConnect).toHaveBeenCalledWith(speakerDestination);
    expect(micConnect).toHaveBeenCalledWith(destinationNode);
    expect(createdGains[0]?.gain.setValueAtTime).toHaveBeenCalledWith(0, 0);
    expect(gainConnect).toHaveBeenCalledWith(speakerDestination);

    mix.cleanup();
    expect(micDisconnect).toHaveBeenCalledTimes(1);
    expect(constantStop).toHaveBeenCalledTimes(1);
    expect(destTrackStop).toHaveBeenCalledTimes(1);
  });

  it("routes countdown beeps and all cue sounds to both speakers and recording mix", () => {
    const connections: Array<{ from: string; to: unknown }> = [];
    const speakerDest = { id: "speakers" };
    const recDest = { id: "recording" } as unknown as MediaStreamAudioDestinationNode;

    const makeFakeContext = () =>
      ({
        currentTime: 0,
        destination: speakerDest,
        createOscillator: () => ({
          type: "sine",
          frequency: createFakeAudioParam(),
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          disconnect: vi.fn(),
          onended: null,
        }),
        createGain: () => ({
          gain: createFakeAudioParam(),
          connect: (to: unknown) => connections.push({ from: "gain", to }),
          disconnect: vi.fn(),
        }),
        createDynamicsCompressor: () => ({
          threshold: createFakeAudioParam(),
          knee: createFakeAudioParam(),
          ratio: createFakeAudioParam(),
          attack: createFakeAudioParam(),
          release: createFakeAudioParam(),
          connect: (to: unknown) => connections.push({ from: "compressor", to }),
          disconnect: vi.fn(),
        }),
        createBiquadFilter: () => ({
          type: "lowpass",
          frequency: createFakeAudioParam(),
          Q: createFakeAudioParam(),
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
      }) as unknown as AudioContext;

    const ctx = makeFakeContext();
    scheduleCountdownBeep(ctx, 0.75, recDest);
    expect(connections.some((c) => c.to === speakerDest)).toBe(true);
    expect(connections.some((c) => c.to === recDest)).toBe(true);

    for (const { value } of CUE_SOUNDS) {
      connections.length = 0;
      scheduleCueTone(ctx, value, 0.75, recDest);
      expect(connections.some((c) => c.to === speakerDest)).toBe(true);
      expect(connections.some((c) => c.to === recDest)).toBe(true);
    }
  });
});
