import * as nativeWide from "@/lib/android-wide";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Route } from "@/routes/index";

describe("Workout setup and full-screen camera flow", () => {
  const stopTrack = vi.fn();

  beforeEach(() => {
    window.localStorage?.clear();
    vi.restoreAllMocks();
    stopTrack.mockReset();

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [{ stop: stopTrack }],
          getAudioTracks: () => [{ stop: stopTrack }],
          getVideoTracks: () => [{ stop: stopTrack }],
        }),
      },
    });

    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      value: vi.fn().mockResolvedValue(undefined),
    });

    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value: vi.fn().mockReturnValue({
        fillStyle: "",
        font: "",
        textAlign: "left",
        fillRect: vi.fn(),
        fillText: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        drawImage: vi.fn(),
        save: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        restore: vi.fn(),
      }),
    });
  });

  it("renders setup first with a 10-second countdown toggle and opens full-screen camera once enabled", async () => {
    const Component = Route.options.component as React.ComponentType;
    render(<Component />);

    expect(screen.getByLabelText("Beep interval in seconds")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start recording" })).not.toBeInTheDocument();

    const countdownSwitch = screen.getByRole("switch", { name: "10-second start countdown" });
    expect(countdownSwitch).toHaveAttribute("aria-checked", "false");

    fireEvent.click(countdownSwitch);
    expect(countdownSwitch).toHaveAttribute("aria-checked", "true");

    const enableButton = screen.getByRole("button", { name: /Enable camera/i });
    await act(async () => {
      fireEvent.click(enableButton);
    });

    await waitFor(() => {
      expect(screen.getByRole("img", { name: /Live camera preview/i })).toBeInTheDocument();
    });

    expect(screen.getByText("READY · 10S COUNTDOWN")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start recording" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to setup" })).toBeInTheDocument();

    const zoomHalf = screen.getByRole("button", { name: "0.5x wide framing" });
    const zoomOne = screen.getByRole("button", { name: "1x normal framing" });
    const zoomThree = screen.getByRole("button", { name: "3x zoomed in" });

    expect(zoomOne).toHaveAttribute("aria-pressed", "true");
    expect(zoomHalf).toHaveAttribute("aria-pressed", "false");
    expect(zoomThree).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(zoomThree);
    expect(zoomThree).toHaveAttribute("aria-pressed", "true");
    expect(zoomOne).toHaveAttribute("aria-pressed", "false");
  });

  it.each([true, false])("uses native wide frames or recovers the rear camera (available=%s)", async (available) => {
    vi.spyOn(nativeWide, "canUseNativeWide").mockReturnValue(true);
    const stop = vi.spyOn(nativeWide.AndroidWideFeed.prototype, "stop").mockResolvedValue();
    const start = vi.spyOn(nativeWide.AndroidWideFeed.prototype, "start")
      .mockImplementation(async function (this: nativeWide.AndroidWideFeed) {
        if (!available) throw new Error("No rear ultra-wide camera");
        this.image = new Image();
      });
    const mic = { stop: vi.fn() };
    const track = {
      stop: vi.fn(), getCapabilities: () => ({ zoom: { min: 0.5, max: 3 } }),
      getSettings: () => ({ deviceId: "rear", zoom: 1 }), applyConstraints: vi.fn(),
    };
    vi.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValue({
      getTracks: () => [mic, track], getAudioTracks: () => [mic], getVideoTracks: () => [track],
    } as unknown as MediaStream);
    vi.stubGlobal("MediaStream", class {
      constructor(public tracks: unknown[]) {}
      getVideoTracks() { return []; }
      getAudioTracks() { return this.tracks; }
      getTracks() { return this.tracks; }
    });
    try {
      const Component = Route.options.component as React.ComponentType;
      const view = render(<Component />);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Enable camera/i })); });
      const wide = screen.getByRole("button", { name: "0.5x wide framing" });
      await act(async () => { fireEvent.click(wide); });
      expect(start).toHaveBeenCalledOnce();
      expect(wide).toHaveAttribute("aria-pressed", String(available));
      if (available) {
        await act(async () => { fireEvent.click(screen.getByRole("button", { name: "1x normal framing" })); });
      } else {
        expect(screen.getByText(/Android couldn’t open/)).toBeInTheDocument();
      }
      expect(stop).toHaveBeenCalledOnce();
      expect(mic.stop).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "1x normal framing" })).toHaveAttribute("aria-pressed", "true");
      view.unmount();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps 1x selected when the browser exposes no 0.5x camera", async () => {
    const Component = Route.options.component as React.ComponentType;
    render(<Component />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enable camera/i }));
    });
    const preview = screen.getByRole("img", { name: /Live camera preview/i });
    expect(preview).toHaveAttribute("width", "1080");
    expect(preview).toHaveAttribute("height", "1920");
    expect(preview.closest("main")).toHaveClass("camera-stage-live");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "0.5x wide framing" }));
    });
    expect(screen.getByRole("button", { name: "1x normal framing" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/hasn’t exposed a 0.5× lens/)).toBeInTheDocument();
  });

  it("uses the active rear camera’s hardware range when it reports 0.5x", async () => {
    let reportedZoom = 1;
    const applyConstraints = vi.fn(async (constraints: { zoom?: { exact: number } }) => {
      if (constraints.zoom) reportedZoom = constraints.zoom.exact;
    });
    const track = {
      stop: stopTrack,
      applyConstraints,
      getSettings: () => ({ deviceId: "rear", width: 2160, height: 3840, zoom: reportedZoom }),
      getCapabilities: () => ({ zoom: { min: 0.5, max: 3 } }),
    };
    vi.mocked(navigator.mediaDevices.getUserMedia).mockResolvedValue({
      getTracks: () => [track],
      getVideoTracks: () => [track],
      getAudioTracks: () => [],
    } as unknown as MediaStream);
    const Component = Route.options.component as React.ComponentType;
    render(<Component />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enable camera/i }));
    });
    const wide = screen.getByRole("button", { name: "0.5x wide framing" });
    await act(async () => { fireEvent.click(wide); });
    expect(wide).toHaveAttribute("aria-pressed", "true");
    expect(reportedZoom).toBe(0.5);
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
  });

  it("starts video recording immediately during the 10-second countdown and plays initial cue beep when intervals start", async () => {
    vi.useFakeTimers();

    const startRecorder = vi.fn();
    const oscillatorStart = vi.fn();
    const frequencies: number[] = [];

    class MockMediaRecorder {
      state = "recording";
      mimeType = "video/webm";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onerror: (() => void) | null = null;
      onstop: (() => void) | null = null;
      static isTypeSupported = () => true;
      start = () => {
        startRecorder();
      };
      stop = vi.fn();
      pause = vi.fn();
      resume = vi.fn();
    }

    const createAudioParam = (recordFreq = false) => ({
      setValueAtTime: (value: number) => {
        if (recordFreq) frequencies.push(value);
      },
      exponentialRampToValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
    });

    class MockAudioContext {
      state = "running";
      currentTime = 0;
      destination = {};
      resume = vi.fn().mockResolvedValue(undefined);
      close = vi.fn().mockResolvedValue(undefined);
      createMediaStreamDestination = () => ({
        stream: {
          getTracks: () => [{ stop: stopTrack }],
          getAudioTracks: () => [{ stop: stopTrack }],
        },
      });
      createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      createOscillator = () => ({
        type: "sine",
        frequency: createAudioParam(true),
        connect: vi.fn(),
        start: oscillatorStart,
        stop: vi.fn(),
        disconnect: vi.fn(),
        onended: null as (() => void) | null,
      });
      createGain = () => ({
        gain: createAudioParam(false),
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
      createDynamicsCompressor = () => ({
        threshold: createAudioParam(false),
        knee: createAudioParam(false),
        ratio: createAudioParam(false),
        attack: createAudioParam(false),
        release: createAudioParam(false),
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
      createBiquadFilter = () => ({
        type: "lowpass",
        frequency: createAudioParam(false),
        Q: createAudioParam(false),
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
    }

    Object.defineProperty(window, "MediaRecorder", {
      configurable: true,
      value: MockMediaRecorder,
    });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: MockAudioContext });
    Object.defineProperty(window, "MediaStream", {
      configurable: true,
      value: class MockMediaStream {
        getTracks = () => [{ stop: stopTrack }];
        getVideoTracks = () => [{ stop: stopTrack }];
        getAudioTracks = () => [{ stop: stopTrack }];
      },
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "captureStream", {
      configurable: true,
      value: vi.fn().mockReturnValue({
        getVideoTracks: () => [{ stop: stopTrack }],
      }),
    });

    const Component = Route.options.component as React.ComponentType;
    const { container } = render(<Component />);

    fireEvent.click(screen.getByRole("switch", { name: "10-second start countdown" }));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enable camera/i }));
    });

    const sourceVideo = container.querySelector("video.camera-source") as HTMLVideoElement;
    act(() => {
      fireEvent(sourceVideo, new Event("playing"));
    });

    const recordButton = screen.getByRole("button", { name: "Start recording" });
    expect(recordButton).not.toBeDisabled();

    await act(async () => {
      fireEvent.click(recordButton);
    });

    // Recording starts immediately while 10-second countdown runs
    expect(startRecorder).toHaveBeenCalledTimes(1);
    expect(screen.getByText("STARTS IN")).toBeInTheDocument();
    expect(screen.getByText("00:10:00")).toBeInTheDocument();
    expect(frequencies).toContain(660);

    // Advance 10 seconds to finish countdown and trigger initial prominent school-bell cue (1380Hz+)
    await act(async () => {
      vi.advanceTimersByTime(10_050);
    });

    expect(screen.getByText("TOTAL TIME")).toBeInTheDocument();
    expect(frequencies).toContain(1380);

    vi.useRealTimers();
  });

  it("supports Rounds display mode showing Round 1 and Round 2 with a 15-second timer each", async () => {
    vi.useFakeTimers();

    class MockMediaRecorder {
      state = "recording";
      mimeType = "video/webm";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onerror: (() => void) | null = null;
      onstop: (() => void) | null = null;
      static isTypeSupported = () => true;
      start = vi.fn();
      stop = vi.fn();
      pause = vi.fn();
      resume = vi.fn();
    }

    const createAudioParam = () => ({
      setValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
    });

    class MockAudioContext {
      state = "running";
      currentTime = 0;
      destination = {};
      resume = vi.fn().mockResolvedValue(undefined);
      close = vi.fn().mockResolvedValue(undefined);
      createMediaStreamDestination = () => ({
        stream: {
          getTracks: () => [{ stop: stopTrack }],
          getAudioTracks: () => [{ stop: stopTrack }],
        },
      });
      createMediaStreamSource = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      createOscillator = () => ({
        type: "sine",
        frequency: createAudioParam(),
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        disconnect: vi.fn(),
        onended: null as (() => void) | null,
      });
      createGain = () => ({
        gain: createAudioParam(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
      createDynamicsCompressor = () => ({
        threshold: createAudioParam(),
        knee: createAudioParam(),
        ratio: createAudioParam(),
        attack: createAudioParam(),
        release: createAudioParam(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
      createBiquadFilter = () => ({
        type: "lowpass",
        frequency: createAudioParam(),
        Q: createAudioParam(),
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
    }

    Object.defineProperty(window, "MediaRecorder", {
      configurable: true,
      value: MockMediaRecorder,
    });
    Object.defineProperty(window, "AudioContext", { configurable: true, value: MockAudioContext });
    Object.defineProperty(window, "MediaStream", {
      configurable: true,
      value: class MockMediaStream {
        getTracks = () => [{ stop: stopTrack }];
        getVideoTracks = () => [{ stop: stopTrack }];
        getAudioTracks = () => [{ stop: stopTrack }];
      },
    });
    Object.defineProperty(HTMLCanvasElement.prototype, "captureStream", {
      configurable: true,
      value: vi.fn().mockReturnValue({
        getVideoTracks: () => [{ stop: stopTrack }],
      }),
    });

    const Component = Route.options.component as React.ComponentType;
    const { container } = render(<Component />);

    fireEvent.click(screen.getByRole("button", { name: "15 sec" }));

    const totalButton = screen.getByRole("button", { name: "Total time" });
    const roundsButton = screen.getByRole("button", { name: "Rounds" });
    expect(totalButton).toHaveAttribute("aria-pressed", "true");
    expect(roundsButton).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(roundsButton);
    expect(roundsButton).toHaveAttribute("aria-pressed", "true");
    expect(totalButton).toHaveAttribute("aria-pressed", "false");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enable camera/i }));
    });

    const sourceVideo = container.querySelector("video.camera-source") as HTMLVideoElement;
    act(() => {
      fireEvent(sourceVideo, new Event("playing"));
    });

    expect(screen.getByText("READY · ROUND 1")).toBeInTheDocument();
    expect(screen.getByText("00:15:00")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Start recording" }));
    });

    expect(screen.getByText("ROUND 1")).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });

    expect(screen.getByText("ROUND 2")).toBeInTheDocument();
    expect(screen.getByText("00:15:00")).toBeInTheDocument();
    expect(screen.getByText("TOTAL 00:15:00")).toBeInTheDocument();

    vi.useRealTimers();
  });

  it("plays a 0.5-second Beep cue sound when selected and previewed", async () => {
    const frequencies: number[] = [];
    const stopTimes: number[] = [];

    const createAudioParam = (recordFreq = false) => ({
      setValueAtTime: (value: number) => {
        if (recordFreq) frequencies.push(value);
      },
      exponentialRampToValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
    });

    class MockAudioContext {
      state = "running";
      currentTime = 0;
      destination = {};
      resume = vi.fn().mockResolvedValue(undefined);
      close = vi.fn().mockResolvedValue(undefined);
      createOscillator = () => ({
        type: "sine",
        frequency: createAudioParam(true),
        connect: vi.fn(),
        start: vi.fn(),
        stop: (when: number) => stopTimes.push(when),
        disconnect: vi.fn(),
        onended: null as (() => void) | null,
      });
      createGain = () => ({
        gain: createAudioParam(false),
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
      createDynamicsCompressor = () => ({
        threshold: createAudioParam(false),
        knee: createAudioParam(false),
        ratio: createAudioParam(false),
        attack: createAudioParam(false),
        release: createAudioParam(false),
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
      createBiquadFilter = () => ({
        type: "lowpass",
        frequency: createAudioParam(false),
        Q: createAudioParam(false),
        connect: vi.fn(),
        disconnect: vi.fn(),
      });
    }

    Object.defineProperty(window, "AudioContext", { configurable: true, value: MockAudioContext });

    const Component = Route.options.component as React.ComponentType;
    render(<Component />);

    const soundSelect = screen.getByRole("combobox", { name: "SOUND" });
    fireEvent.keyDown(soundSelect, { key: "Enter" });
    fireEvent.click(screen.getByRole("option", { name: "Beep" }));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Test interval beep" }));
    });

    expect(frequencies).toContain(987.77);
    expect(stopTimes.every((t) => t <= 0.55)).toBe(true);
  });

  it("shows an Android install button when beforeinstallprompt fires and hides after acceptance", async () => {
    const Component = Route.options.component as React.ComponentType;
    render(<Component />);

    expect(screen.queryByRole("button", { name: "Install app" })).not.toBeInTheDocument();

    const promptMock = vi.fn().mockResolvedValue(undefined);
    const installEvent = new Event("beforeinstallprompt") as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
    };
    installEvent.prompt = promptMock;
    installEvent.userChoice = Promise.resolve({ outcome: "accepted", platform: "android" });

    act(() => {
      window.dispatchEvent(installEvent);
    });

    const installButton = screen.getByRole("button", { name: "Install app" });
    await act(async () => {
      fireEvent.click(installButton);
    });

    expect(promptMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Install app" })).not.toBeInTheDocument();
  });

  it("opens the Web Lens Picker, previews rear lenses, and binds 0.5x to switch lenses automatically", async () => {
    window.localStorage.clear();

    const getUserMediaMock = vi
      .fn()
      .mockImplementation(async (constraints?: MediaStreamConstraints) => {
        const videoConstraint = constraints?.video as MediaTrackConstraints | undefined;
        const requestedDeviceId =
          typeof videoConstraint?.deviceId === "object" && "exact" in videoConstraint.deviceId
            ? String(videoConstraint.deviceId.exact)
            : "rear-0";

        const track = {
          stop: stopTrack,
          getSettings: () => ({ deviceId: requestedDeviceId, width: 2160, height: 3840, zoom: 1 }),
          getCapabilities: () => ({
            width: { min: 640, max: 2160 },
            height: { min: 480, max: 3840 },
            zoom: { min: 1, max: 5 },
          }),
          applyConstraints: vi.fn().mockResolvedValue(undefined),
        };

        return {
          getTracks: () => [track],
          getAudioTracks: () => [{ stop: stopTrack }],
          getVideoTracks: () => [track],
        };
      });

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: getUserMediaMock,
        enumerateDevices: vi.fn().mockResolvedValue([
          {
            deviceId: "rear-0",
            groupId: "g1",
            kind: "videoinput",
            label: "camera2 0, facing back",
          },
          {
            deviceId: "rear-2",
            groupId: "g2",
            kind: "videoinput",
            label: "camera2 2, facing back",
          },
          {
            deviceId: "front-1",
            groupId: "g3",
            kind: "videoinput",
            label: "camera2 1, facing front",
          },
        ]),
      },
    });

    const Component = Route.options.component as React.ComponentType;
    render(<Component />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enable camera/i }));
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Camera lenses" })).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Camera lenses" }));
    });

    expect(screen.getByRole("dialog", { name: "Camera lenses" })).toBeInTheDocument();
    expect(screen.getByText("4K · 1×–5×")).toBeInTheDocument();
    expect(screen.getByText("Lens 1 · Main")).toBeInTheDocument();
    expect(screen.getByText("Lens 2 · Cam 2")).toBeInTheDocument();

    // Bind Lens 2 · Cam 2 to 0.5x
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Assign Lens 2 · Cam 2 to 0.5×" }));
    });

    expect(screen.getByRole("button", { name: "Reset saved lenses" })).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close lenses" }));
    });

    // Tapping 0.5x zoom switches camera stream to bound lens rear-2
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "0.5x wide framing" }));
    });

    expect(getUserMediaMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        video: expect.objectContaining({
          deviceId: { exact: "rear-2" },
        }),
      }),
    );

    // Tapping 1x switches back to main rear-0 lens and stops the prior video track first
    stopTrack.mockClear();
    const callOrder: string[] = [];
    const trackedStop = vi.fn(() => callOrder.push("stop"));
    const prevImplementation = getUserMediaMock.getMockImplementation();
    getUserMediaMock.mockImplementation(async (constraints?: MediaStreamConstraints) => {
      callOrder.push("getUserMedia");
      const stream = await prevImplementation!(constraints);
      const vTrack = stream.getVideoTracks()[0];
      vTrack.stop = trackedStop;
      return stream;
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Camera lenses" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Lens 1 · Main/i }));
    });
    expect(callOrder[0]).toBe("getUserMedia");

    callOrder.length = 0;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Lens 2 · Cam 2/i }));
    });
    expect(callOrder.slice(0, 2)).toEqual(["stop", "getUserMedia"]);
  });

  it("recovers the working rear lens and shows an inline error when a secondary lens throws NotReadableError", async () => {
    window.localStorage.clear();

    const getUserMediaMock = vi
      .fn()
      .mockImplementation(async (constraints?: MediaStreamConstraints) => {
        const videoConstraint = constraints?.video as MediaTrackConstraints | undefined;
        const requestedDeviceId =
          typeof videoConstraint?.deviceId === "object" && "exact" in videoConstraint.deviceId
            ? String(videoConstraint.deviceId.exact)
            : "rear-0";

        if (requestedDeviceId === "rear-2") {
          const err = new Error("Could not start video source");
          err.name = "NotReadableError";
          throw err;
        }

        const track = {
          stop: stopTrack,
          readyState: "live",
          getSettings: () => ({ deviceId: requestedDeviceId, width: 2160, height: 3840, zoom: 1 }),
          getCapabilities: () => ({
            width: { min: 640, max: 2160 },
            height: { min: 480, max: 3840 },
            zoom: { min: 1, max: 5 },
          }),
          applyConstraints: vi.fn().mockResolvedValue(undefined),
        };

        return {
          getTracks: () => [track],
          getAudioTracks: () => [{ stop: stopTrack, readyState: "live" }],
          getVideoTracks: () => [track],
        };
      });

    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: getUserMediaMock,
        enumerateDevices: vi.fn().mockResolvedValue([
          {
            deviceId: "rear-0",
            groupId: "g1",
            kind: "videoinput",
            label: "camera2 0, facing back",
          },
          {
            deviceId: "rear-2",
            groupId: "g2",
            kind: "videoinput",
            label: "camera2 2, facing back",
          },
        ]),
      },
    });

    const Component = Route.options.component as React.ComponentType;
    render(<Component />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Enable camera/i }));
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Camera lenses" })).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Camera lenses" }));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Lens 2 · Cam 2/i }));
    });

    await waitFor(() => {
      expect(
        screen.getByText(
          "That rear lens could not be opened. Restored your previous lens.",
        ),
      ).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: /^Lens 1 · Main/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});
