import { PWAInstallButton } from "@/components/PWAInstallButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import {
  AlertCircle,
  ArrowLeft,
  Camera,
  Check,
  Circle,
  Download,
  FlipHorizontal,
  Minus,
  Pause,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  SlidersHorizontal,
  Square,
  Timer,
  Volume2,
  X,
} from "lucide-react";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  type CameraStreamCapabilities,
  clearLensPresetMap,
  type DetectedCameraLens,
  filterRearCameraLenses,
  formatCapabilitySummary,
  type LensPresetMap,
  loadLensPresetMap,
  readTrackCapabilities,
  resolveRearLensForZoom,
  saveLensPresetMap,
  upgradeTrackToMaxPortraitResolution,
  type ZoomPresetKey,
} from "@/lib/camera-lenses";
import { computePortraitZoomDrawRect, drawRecordingOverlay } from "@/lib/video-renderer";
import {
  COUNTDOWN_DURATION_SECONDS,
  formatElapsedTime,
  getBeepIndex,
  getCountdownRemainingSeconds,
  getMillisecondsUntilNextBeep,
  getRoundNumber,
  getRoundRemainingMilliseconds,
  MAX_INTERVAL_SECONDS,
  MIN_INTERVAL_SECONDS,
  SUGGESTED_INTERVALS_SECONDS,
  type TimerDisplayMode,
} from "@/lib/workout-timer";

type SessionPhase = "ready" | "countdown" | "recording" | "paused" | "finishing" | "complete";

type CueSound = "beep" | "airhorn" | "school-bell" | "buzzer" | "foghorn";

type ZoomLevel = 0.5 | 1 | 3;

const ZOOM_OPTIONS: { value: ZoomLevel; label: string; ariaLabel: string }[] = [
  { value: 0.5, label: "0.5×", ariaLabel: "0.5x wide framing" },
  { value: 1, label: "1×", ariaLabel: "1x normal framing" },
  { value: 3, label: "3×", ariaLabel: "3x zoomed in" },
];

const CUE_SOUNDS: { value: CueSound; label: string }[] = [
  { value: "beep", label: "Beep" },
  { value: "airhorn", label: "Airhorn" },
  { value: "school-bell", label: "School bell" },
  { value: "buzzer", label: "Buzzer" },
  { value: "foghorn", label: "Foghorn" },
];
const CAPTURE_WIDTH = 1080;
const CAPTURE_HEIGHT = 1920;

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "emomcam — Workout Camera" },
      {
        name: "description",
        content:
          "Record training sessions in portrait with a hundredths timer and interval cues mixed into your microphone audio.",
      },
      { property: "og:title", content: "emomcam — Workout Camera" },
      {
        property: "og:description",
        content:
          "Record training sessions in portrait with a hundredths timer and interval cues mixed into your microphone audio.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: WorkoutRecorder,
});

export function WorkoutRecorder() {
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraFacing, setCameraFacing] = useState<"environment" | "user">("environment");
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [phase, setPhase] = useState<SessionPhase>("ready");
  const [intervalSeconds, setIntervalSeconds] = useState(60);
  const [intervalDraft, setIntervalDraft] = useState("60");
  const [beepsEnabled, setBeepsEnabled] = useState(true);
  const [countdownEnabled, setCountdownEnabled] = useState(false);
  const [countdownRemaining, setCountdownRemaining] = useState(COUNTDOWN_DURATION_SECONDS);
  const [timerDisplayMode, setTimerDisplayMode] = useState<TimerDisplayMode>("total");
  const [zoomLevel, setZoomLevel] = useState<ZoomLevel>(1);
  const [cueSound, setCueSound] = useState<CueSound>("school-bell");
  const [cueVolume, setCueVolume] = useState(0.75);
  const [elapsedMilliseconds, setElapsedMilliseconds] = useState(0);
  const [isStarting, setIsStarting] = useState(false);
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null);
  const [recordingName, setRecordingName] = useState("emomcam-workout.webm");
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const [isSavingToAndroid, setIsSavingToAndroid] = useState(false);
  const [savedToAndroid, setSavedToAndroid] = useState(false);
  const [rearLenses, setRearLenses] = useState<DetectedCameraLens[]>([]);
  const [activeCameraDeviceId, setActiveCameraDeviceId] = useState<string | null>(null);
  const [lensPresetMap, setLensPresetMap] = useState<LensPresetMap>(() => loadLensPresetMap());
  const [lensPickerOpen, setLensPickerOpen] = useState(false);
  const [cameraCapabilities, setCameraCapabilities] = useState<CameraStreamCapabilities>({
    width: 0,
    height: 0,
    minZoom: null,
    maxZoom: null,
    currentZoom: null,
  });

  const sourceVideoRef = useRef<HTMLVideoElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const cameraFacingRef = useRef(cameraFacing);
  const zoomLevelRef = useRef<ZoomLevel>(zoomLevel);
  const appliedHardwareZoomRef = useRef(1);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const captureVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const recordingAudioDestinationRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const microphoneSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const recordingUrlRef = useRef<string | null>(null);
  const recordingBlobRef = useRef<Blob | null>(null);
  const recordingMimeRef = useRef("video/webm");
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const sessionStartedAtRef = useRef<number | null>(null);
  const elapsedBeforeStartRef = useRef(0);
  const lastBeepIndexRef = useRef(0);
  const countdownStartedAtRef = useRef<number | null>(null);
  const countdownRemainingRef = useRef(COUNTDOWN_DURATION_SECONDS);
  const beepsEnabledRef = useRef(beepsEnabled);
  const cueSoundRef = useRef(cueSound);
  const cueVolumeRef = useRef(cueVolume);
  const timerSnapshotRef = useRef({
    elapsedMilliseconds: 0,
    intervalSeconds: 60,
    phase: "ready" as SessionPhase,
    countdownRemaining: COUNTDOWN_DURATION_SECONDS,
    timerDisplayMode: "total" as TimerDisplayMode,
  });

  cameraFacingRef.current = cameraFacing;
  zoomLevelRef.current = zoomLevel;
  beepsEnabledRef.current = beepsEnabled;
  cueSoundRef.current = cueSound;
  cueVolumeRef.current = cueVolume;
  timerSnapshotRef.current = {
    elapsedMilliseconds,
    intervalSeconds,
    phase,
    countdownRemaining,
    timerDisplayMode,
  };

  const sessionLocked =
    phase === "countdown" || phase === "recording" || phase === "paused" || phase === "finishing";
  const nextBeepIn = getMillisecondsUntilNextBeep(elapsedMilliseconds, intervalSeconds);

  const releaseRecordingUrl = useCallback(() => {
    if (recordingUrlRef.current) {
      URL.revokeObjectURL(recordingUrlRef.current);
      recordingUrlRef.current = null;
    }
    recordingBlobRef.current = null;
    setSavedToAndroid(false);
    setRecordingUrl(null);
  }, []);

  const cleanupRecordingAudio = useCallback(() => {
    microphoneSourceRef.current?.disconnect();
    microphoneSourceRef.current = null;
    recordingAudioDestinationRef.current?.stream.getTracks().forEach((track) => track.stop());
    recordingAudioDestinationRef.current = null;
  }, []);

  const releaseWakeLock = useCallback(() => {
    const sentinel = wakeLockRef.current;
    wakeLockRef.current = null;
    if (sentinel) {
      void sentinel.release().catch(() => {});
    }
  }, []);

  const requestWakeLock = useCallback(async () => {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
      };
      if (nav.wakeLock && !wakeLockRef.current) {
        wakeLockRef.current = await nav.wakeLock.request("screen");
      }
    } catch {
      // Wake Lock is optional; ignore on unsupported browsers or battery saver mode.
    }
  }, []);

  const ensureAudioContext = useCallback(async () => {
    const AudioCtx =
      window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (typeof AudioCtx !== "function") {
      throw new Error("Audio playback is not supported in this browser.");
    }

    if (!audioContextRef.current || audioContextRef.current.state === "closed") {
      audioContextRef.current = new AudioCtx();
    }

    if (audioContextRef.current.state === "suspended") {
      await audioContextRef.current.resume();
    }

    return audioContextRef.current;
  }, []);

  const playCountdownBeep = useCallback(() => {
    const context = audioContextRef.current;
    if (!context || context.state !== "running") return;

    const startedAt = context.currentTime;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const peak = Math.max(0.001, cueVolumeRef.current * 0.35);

    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(660, startedAt);
    gain.gain.setValueAtTime(0.001, startedAt);
    gain.gain.exponentialRampToValueAtTime(peak, startedAt + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, startedAt + 0.14);
    oscillator.connect(gain);
    gain.connect(context.destination);
    if (recordingAudioDestinationRef.current) {
      gain.connect(recordingAudioDestinationRef.current);
    }
    oscillator.start(startedAt);
    oscillator.stop(startedAt + 0.16);
    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
    };
  }, []);

  const playTone = useCallback(() => {
    const context = audioContextRef.current;
    if (!context || context.state !== "running") return;

    const startedAt = context.currentTime;
    const volume = Math.max(0.001, cueVolumeRef.current);

    const masterGain = context.createGain();
    masterGain.gain.setValueAtTime(volume, startedAt);

    let outputNode: AudioNode = masterGain;
    if (typeof context.createDynamicsCompressor === "function") {
      const compressor = context.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-12, startedAt);
      compressor.knee.setValueAtTime(8, startedAt);
      compressor.ratio.setValueAtTime(6, startedAt);
      compressor.attack.setValueAtTime(0.003, startedAt);
      compressor.release.setValueAtTime(0.15, startedAt);
      masterGain.connect(compressor);
      outputNode = compressor;
    }

    outputNode.connect(context.destination);
    if (recordingAudioDestinationRef.current) {
      outputNode.connect(recordingAudioDestinationRef.current);
    }

    const scheduleVoice = (
      type: OscillatorType,
      freqStart: number,
      freqEnd: number,
      start: number,
      duration: number,
      level: number,
      attack = 0.018,
      target: AudioNode = masterGain,
    ) => {
      const osc = context.createOscillator();
      const gain = context.createGain();

      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, start);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(
          Math.max(20, freqEnd),
          start + Math.min(0.06, duration * 0.4),
        );
      }

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.002, level), start + attack);
      gain.gain.setValueAtTime(Math.max(0.002, level), start + Math.max(attack, duration - 0.08));
      gain.gain.exponentialRampToValueAtTime(0.001, start + duration);

      osc.connect(gain);
      gain.connect(target);
      osc.start(start);
      osc.stop(start + duration + 0.02);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
    };

    const sound = cueSoundRef.current;

    if (sound === "beep") {
      // Crisp 0.5s gym-timer beep
      const beepDuration = 0.5;
      scheduleVoice("sine", 987.77, 987.77, startedAt, beepDuration, 0.55, 0.012);
      scheduleVoice("triangle", 1_975.53, 1_975.53, startedAt, beepDuration, 0.22, 0.012);
      return;
    }

    if (sound === "airhorn") {
      // Punchy 0.5s double-blast sports airhorn
      let hornBus: AudioNode = masterGain;
      if (typeof context.createBiquadFilter === "function") {
        const filter = context.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(2_900, startedAt);
        filter.Q.setValueAtTime(2.2, startedAt);
        filter.connect(masterGain);
        hornBus = filter;
      }

      const blasts = [
        { offset: 0, duration: 0.11 },
        { offset: 0.14, duration: 0.36 },
      ];
      const hornVoices = [
        { start: 325, end: 349.23, level: 0.48 },
        { start: 435, end: 466.16, level: 0.42 },
        { start: 492, end: 523.25, level: 0.36 },
        { start: 500, end: 530, level: 0.28 },
      ];

      for (const blast of blasts) {
        for (const voice of hornVoices) {
          scheduleVoice(
            "sawtooth",
            voice.start,
            voice.end,
            startedAt + blast.offset,
            blast.duration,
            voice.level,
            0.01,
            hornBus,
          );
        }
      }
      return;
    }

    if (sound === "school-bell") {
      // Crisp 0.5s mechanical bell with rapid clapper strike trill
      const bellDuration = 0.5;
      const trillDuration = 0.36;
      const strikeBus = context.createGain();
      strikeBus.gain.setValueAtTime(0.55, startedAt);

      const clapperLfo = context.createOscillator();
      const clapperDepth = context.createGain();
      clapperLfo.type = "square";
      clapperLfo.frequency.setValueAtTime(24, startedAt);
      clapperDepth.gain.setValueAtTime(0.45, startedAt);
      clapperDepth.gain.setValueAtTime(0.45, startedAt + trillDuration);
      clapperDepth.gain.linearRampToValueAtTime(0, startedAt + trillDuration + 0.04);
      clapperLfo.connect(clapperDepth);
      clapperDepth.connect(strikeBus.gain);
      clapperLfo.start(startedAt);
      clapperLfo.stop(startedAt + bellDuration + 0.01);
      clapperLfo.onended = () => {
        clapperLfo.disconnect();
        clapperDepth.disconnect();
        strikeBus.disconnect();
      };

      strikeBus.connect(masterGain);

      const partials = [
        { freq: 1_380, type: "triangle" as OscillatorType, level: 0.46 },
        { freq: 2_090, type: "sine" as OscillatorType, level: 0.36 },
        { freq: 2_780, type: "sine" as OscillatorType, level: 0.32 },
        { freq: 3_620, type: "sine" as OscillatorType, level: 0.22 },
      ];

      for (const partial of partials) {
        const osc = context.createOscillator();
        const env = context.createGain();
        osc.type = partial.type;
        osc.frequency.setValueAtTime(partial.freq, startedAt);
        env.gain.setValueAtTime(0.001, startedAt);
        env.gain.exponentialRampToValueAtTime(partial.level, startedAt + 0.012);
        env.gain.setValueAtTime(partial.level, startedAt + trillDuration);
        env.gain.exponentialRampToValueAtTime(0.001, startedAt + bellDuration);
        osc.connect(env);
        env.connect(strikeBus);
        osc.start(startedAt);
        osc.stop(startedAt + bellDuration + 0.01);
        osc.onended = () => {
          osc.disconnect();
          env.disconnect();
        };
      }
      return;
    }

    if (sound === "buzzer") {
      // 0.5s scoreboard / game-show buzzer
      const buzzDuration = 0.5;
      let buzzBus: AudioNode = masterGain;
      if (typeof context.createBiquadFilter === "function") {
        const filter = context.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(1_250, startedAt);
        filter.Q.setValueAtTime(1.8, startedAt);
        filter.connect(masterGain);
        buzzBus = filter;
      }

      const buzzVoices = [
        { freq: 95, type: "sawtooth" as OscillatorType, level: 0.42 },
        { freq: 110, type: "square" as OscillatorType, level: 0.38 },
        { freq: 146.83, type: "sawtooth" as OscillatorType, level: 0.34 },
        { freq: 155.56, type: "square" as OscillatorType, level: 0.28 },
        { freq: 220, type: "square" as OscillatorType, level: 0.22 },
      ];

      for (const voice of buzzVoices) {
        scheduleVoice(
          voice.type,
          voice.freq,
          voice.freq,
          startedAt,
          buzzDuration,
          voice.level,
          0.012,
          buzzBus,
        );
      }
      return;
    }

    // Foghorn: 0.5s deep ship warning blast
    const hornDuration = 0.5;
    let fogBus: AudioNode = masterGain;
    if (typeof context.createBiquadFilter === "function") {
      const filter = context.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(680, startedAt);
      filter.Q.setValueAtTime(1.8, startedAt);
      filter.connect(masterGain);
      fogBus = filter;
    }

    const fogVoices = [
      { freq: 65.41, level: 0.56 },
      { freq: 98.0, level: 0.44 },
      { freq: 130.81, level: 0.34 },
      { freq: 132.2, level: 0.26 },
    ];

    for (const voice of fogVoices) {
      const osc = context.createOscillator();
      const gain = context.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(voice.freq, startedAt);
      osc.frequency.setValueAtTime(voice.freq, startedAt + hornDuration - 0.16);
      osc.frequency.exponentialRampToValueAtTime(voice.freq * 0.96, startedAt + hornDuration);

      gain.gain.setValueAtTime(0.001, startedAt);
      gain.gain.exponentialRampToValueAtTime(voice.level, startedAt + 0.06);
      gain.gain.setValueAtTime(voice.level, startedAt + hornDuration - 0.12);
      gain.gain.exponentialRampToValueAtTime(0.001, startedAt + hornDuration);

      osc.connect(gain);
      gain.connect(fogBus);
      osc.start(startedAt);
      osc.stop(startedAt + hornDuration + 0.01);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
    }
  }, []);

  const refreshRearLenses = useCallback(async () => {
    if (typeof navigator.mediaDevices?.enumerateDevices !== "function") {
      return [] as DetectedCameraLens[];
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      let detected = filterRearCameraLenses(devices);

      const nativeSpecsJson = (
        window as Window & {
          EmomcamCamera?: { getRearCameraSpecs?: () => string };
        }
      ).EmomcamCamera?.getRearCameraSpecs?.();

      if (nativeSpecsJson) {
        try {
          const specs = JSON.parse(nativeSpecsJson) as Array<{
            cameraId?: string;
            isUltraWide?: boolean;
            isTelephoto?: boolean;
          }>;
          detected = detected.map((lens) => {
            const match = lens.rawLabel.match(/camera2\s*(\d+)/i);
            const camId = match?.[1];
            const spec = camId ? specs.find((item) => item.cameraId === camId) : undefined;
            if (!spec) return lens;
            return {
              ...lens,
              isLikelyUltraWide: lens.isLikelyUltraWide || Boolean(spec.isUltraWide),
              isLikelyTelephoto: lens.isLikelyTelephoto || Boolean(spec.isTelephoto),
              label: spec.isUltraWide
                ? `${lens.label.split("·")[0]?.trim()} · Ultra-Wide`
                : spec.isTelephoto
                  ? `${lens.label.split("·")[0]?.trim()} · Telephoto`
                  : lens.label,
            };
          });
        } catch {
          // Ignore malformed native spec payload.
        }
      }

      setRearLenses(detected);
      return detected;
    } catch {
      return [] as DetectedCameraLens[];
    }
  }, []);

  const openCamera = useCallback(
    async (facing: "environment" | "user" = cameraFacing, explicitDeviceId?: string) => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          "Camera access needs a secure browser connection. Open this page over HTTPS and try again.",
        );
        return false;
      }

      setCameraError(null);
      setCameraReady(false);

      const videoConstraints: MediaTrackConstraints = explicitDeviceId
        ? {
            deviceId: { exact: explicitDeviceId },
            width: { ideal: 2160 },
            height: { ideal: 3840 },
          }
        : {
            facingMode: { ideal: facing },
            width: { ideal: 2160 },
            height: { ideal: 3840 },
          };

      try {
        let nextStream: MediaStream;
        try {
          nextStream = await navigator.mediaDevices.getUserMedia({
            video: videoConstraints,
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        } catch (constraintError) {
          const name = constraintError instanceof Error ? constraintError.name : "";
          if (name === "OverconstrainedError" || name === "TypeError") {
            nextStream = await navigator.mediaDevices.getUserMedia({
              video: explicitDeviceId
                ? { deviceId: { exact: explicitDeviceId } }
                : { facingMode: { ideal: facing } },
              audio: true,
            });
          } else {
            throw constraintError;
          }
        }

        const nextTrack = nextStream.getVideoTracks()[0];
        if (nextTrack) {
          await upgradeTrackToMaxPortraitResolution(nextTrack);
        }

        const previousStream = cameraStreamRef.current;
        appliedHardwareZoomRef.current = 1;
        cameraStreamRef.current = nextStream;
        setCameraStream(nextStream);
        setCameraFacing(facing);

        const settingsDeviceId =
          typeof nextTrack?.getSettings === "function"
            ? (nextTrack.getSettings().deviceId ?? null)
            : null;
        setActiveCameraDeviceId(explicitDeviceId ?? settingsDeviceId);
        setCameraCapabilities(readTrackCapabilities(nextTrack));
        previousStream?.getTracks().forEach((track) => track.stop());

        if (facing === "environment") {
          void refreshRearLenses();
        }
        return true;
      } catch (error) {
        const errorName = error instanceof Error ? error.name : "";
        if (errorName === "NotAllowedError" || errorName === "SecurityError") {
          setCameraError(
            "Allow camera and microphone access in your browser settings, then try again.",
          );
        } else if (errorName === "NotFoundError" || errorName === "DevicesNotFoundError") {
          setCameraError("A camera and microphone could not be found on this device.");
        } else if (errorName === "NotReadableError" || errorName === "TrackStartError") {
          setCameraError("The camera is already in use by another app. Close it and try again.");
        } else {
          setCameraError(
            "The camera could not be opened. Check your browser permissions and try again.",
          );
        }
        return false;
      }
    },
    [cameraFacing, refreshRearLenses],
  );

  const closeCamera = useCallback(() => {
    if (sessionLocked) return;
    releaseRecordingUrl();
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    setCameraStream(null);
    setCameraReady(false);
    setCameraError(null);
    setRecordingError(null);
    setLensPickerOpen(false);
    setElapsedMilliseconds(0);
    elapsedBeforeStartRef.current = 0;
    lastBeepIndexRef.current = 0;
    setPhase("ready");
  }, [releaseRecordingUrl, sessionLocked]);

  useEffect(() => {
    const video = sourceVideoRef.current;
    if (!video || !cameraStream) return;

    video.srcObject = cameraStream;
    void video.play().catch(() => {
      setCameraError("The camera preview could not start. Tap Enable camera to try again.");
    });
  }, [cameraStream]);

  useEffect(() => {
    const videoTrack = cameraStream?.getVideoTracks()[0];
    if (!videoTrack) {
      appliedHardwareZoomRef.current = 1;
      return;
    }

    let cancelled = false;

    const syncZoom = async () => {
      const capabilities =
        typeof videoTrack.getCapabilities === "function"
          ? (videoTrack.getCapabilities() as MediaTrackCapabilities & {
              zoom?: { min?: number; max?: number };
            })
          : null;
      const minZoom = capabilities?.zoom?.min;
      const maxZoom = capabilities?.zoom?.max;

      const usingCustomPresetLens =
        Boolean(activeCameraDeviceId) &&
        (activeCameraDeviceId === lensPresetMap["0.5"] ||
          activeCameraDeviceId === lensPresetMap["3"]);

      if (
        typeof minZoom === "number" &&
        typeof maxZoom === "number" &&
        typeof videoTrack.applyConstraints === "function"
      ) {
        const targetHwZoom = usingCustomPresetLens
          ? Math.min(maxZoom, Math.max(minZoom, 1))
          : Math.min(maxZoom, Math.max(minZoom, zoomLevel));

        try {
          await videoTrack.applyConstraints({
            advanced: [{ zoom: targetHwZoom } as MediaTrackConstraintSet],
          });
        } catch {
          try {
            await videoTrack.applyConstraints({
              zoom: targetHwZoom,
            } as MediaTrackConstraints);
          } catch {
            // Browser rejected zoom constraint; rely on UHD crop for 3x.
          }
        }

        if (cancelled) return;

        const settings =
          typeof videoTrack.getSettings === "function"
            ? (videoTrack.getSettings() as MediaTrackSettings & { zoom?: number })
            : null;
        const reportedZoom =
          typeof settings?.zoom === "number" && settings.zoom > 0 ? settings.zoom : targetHwZoom;
        appliedHardwareZoomRef.current = reportedZoom;
      } else {
        appliedHardwareZoomRef.current = 1;
      }

      setCameraCapabilities(readTrackCapabilities(videoTrack));
    };

    void syncZoom();

    return () => {
      cancelled = true;
    };
  }, [activeCameraDeviceId, cameraStream, lensPresetMap, zoomLevel]);

  useEffect(() => {
    const canvas = previewCanvasRef.current;
    const video = sourceVideoRef.current;
    const context = canvas?.getContext("2d", { alpha: false });
    if (!canvas || !video || !context || !cameraStream) return;

    canvas.width = CAPTURE_WIDTH;
    canvas.height = CAPTURE_HEIGHT;

    const styles = window.getComputedStyle(document.documentElement);
    const cameraFill = styles.getPropertyValue("--camera-fill").trim() || "#13161d";
    const cameraOverlay =
      styles.getPropertyValue("--camera-overlay").trim() || "rgba(19, 22, 29, 0.86)";
    const cameraForeground = styles.getPropertyValue("--camera-foreground").trim() || "#f9faf6";
    const cameraAccent = styles.getPropertyValue("--camera-accent").trim() || "#a5f046";
    let frameId = 0;

    const drawFrame = () => {
      const width = canvas.width;
      const height = canvas.height;
      context.fillStyle = cameraFill;
      context.fillRect(0, 0, width, height);

      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
        const { drawX, drawY, drawnWidth, drawnHeight } = computePortraitZoomDrawRect(
          width,
          height,
          video.videoWidth,
          video.videoHeight,
          zoomLevelRef.current,
          appliedHardwareZoomRef.current,
        );

        if (cameraFacingRef.current === "user") {
          context.save();
          context.translate(width, 0);
          context.scale(-1, 1);
          context.drawImage(video, drawX, drawY, drawnWidth, drawnHeight);
          context.restore();
        } else {
          context.drawImage(video, drawX, drawY, drawnWidth, drawnHeight);
        }
      }

      const snapshot = timerSnapshotRef.current;
      const liveElapsedMilliseconds =
        snapshot.phase === "recording" && sessionStartedAtRef.current !== null
          ? Math.max(
              snapshot.elapsedMilliseconds,
              elapsedBeforeStartRef.current +
                Math.max(0, performance.now() - sessionStartedAtRef.current),
            )
          : snapshot.elapsedMilliseconds;
      const liveCountdownRemaining =
        snapshot.phase === "countdown" && countdownStartedAtRef.current !== null
          ? getCountdownRemainingSeconds(
              Math.max(0, performance.now() - countdownStartedAtRef.current),
            )
          : snapshot.countdownRemaining;

      drawRecordingOverlay(
        context,
        width,
        height,
        {
          phase: snapshot.phase,
          elapsedMilliseconds: liveElapsedMilliseconds,
          intervalSeconds: snapshot.intervalSeconds,
          countdownRemaining: liveCountdownRemaining,
          timerDisplayMode: snapshot.timerDisplayMode,
          beepsEnabled: beepsEnabledRef.current,
        },
        {
          overlayFill: cameraOverlay,
          foreground: cameraForeground,
          accent: cameraAccent,
        },
      );

      frameId = window.requestAnimationFrame(drawFrame);
    };

    drawFrame();
    return () => window.cancelAnimationFrame(frameId);
  }, [cameraStream]);

  useEffect(() => {
    if (phase === "countdown" || phase === "recording") {
      void requestWakeLock();
    } else {
      releaseWakeLock();
    }
  }, [phase, releaseWakeLock, requestWakeLock]);

  useEffect(() => {
    if (phase !== "countdown") return;

    const countdownStartedAt = countdownStartedAtRef.current;
    if (countdownStartedAt === null) return;

    playCountdownBeep();
    const timerId = window.setInterval(() => {
      const elapsed = performance.now() - countdownStartedAt;
      const remainingSeconds = getCountdownRemainingSeconds(elapsed);
      if (remainingSeconds < countdownRemainingRef.current) {
        countdownRemainingRef.current = remainingSeconds;
        setCountdownRemaining(remainingSeconds);
        if (remainingSeconds > 0) playCountdownBeep();
      }

      if (remainingSeconds === 0) {
        window.clearInterval(timerId);
        sessionStartedAtRef.current = countdownStartedAt + COUNTDOWN_DURATION_SECONDS * 1_000;
        elapsedBeforeStartRef.current = 0;
        lastBeepIndexRef.current = 0;
        if (beepsEnabledRef.current) {
          playTone();
        }
        setPhase("recording");
      }
    }, 50);

    return () => window.clearInterval(timerId);
  }, [phase, playCountdownBeep, playTone]);

  useEffect(() => {
    if (phase !== "recording" || sessionStartedAtRef.current === null) return;

    const tick = () => {
      const startedAt = sessionStartedAtRef.current;
      if (startedAt === null) return;

      const elapsed = elapsedBeforeStartRef.current + performance.now() - startedAt;
      setElapsedMilliseconds(elapsed);

      const beepIndex = getBeepIndex(elapsed, intervalSeconds);
      if (beepIndex > lastBeepIndexRef.current) {
        lastBeepIndexRef.current = beepIndex;
        if (beepsEnabled) playTone();
      }
    };

    tick();
    const timerId = window.setInterval(tick, 50);
    return () => window.clearInterval(timerId);
  }, [beepsEnabled, intervalSeconds, phase, playTone]);

  useEffect(
    () => () => {
      releaseWakeLock();
      cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
      captureVideoTrackRef.current?.stop();
      cleanupRecordingAudio();
      if (audioContextRef.current && audioContextRef.current.state !== "closed") {
        void audioContextRef.current.close();
      }
      if (recordingUrlRef.current) URL.revokeObjectURL(recordingUrlRef.current);
    },
    [cleanupRecordingAudio, releaseWakeLock],
  );

  const handlePreviewTone = async () => {
    try {
      await ensureAudioContext();
      playTone();
    } catch {
      setRecordingError("This browser could not play the cue sound.");
    }
  };

  const handleEnableCamera = async () => {
    setCameraError(null);
    setRecordingError(null);
    setIsStarting(true);
    try {
      const cameraPromise = openCamera(cameraFacing);
      void ensureAudioContext().catch(() => {});
      await cameraPromise;
    } finally {
      setIsStarting(false);
    }
  };

  const handleStart = async () => {
    setRecordingError(null);
    setLensPickerOpen(false);

    if (!cameraStream) {
      await handleEnableCamera();
      return;
    }

    const canvas = previewCanvasRef.current;
    if (!canvas || !cameraReady) return;

    setIsStarting(true);
    try {
      await ensureAudioContext();
      if (typeof canvas.captureStream !== "function" || typeof MediaRecorder !== "function") {
        throw new Error("Video recording is not supported by this browser.");
      }

      releaseRecordingUrl();
      const canvasStream = canvas.captureStream(30);
      const videoTracks = canvasStream.getVideoTracks();
      const captureVideoTrack = videoTracks[0];
      if (!captureVideoTrack) throw new Error("The workout video could not be captured.");

      const audioContext = audioContextRef.current;
      if (!audioContext) throw new Error("Audio recording could not be prepared.");

      const recordingAudioDestination = audioContext.createMediaStreamDestination();
      recordingAudioDestinationRef.current = recordingAudioDestination;
      const microphoneTracks = cameraStream.getAudioTracks();
      if (microphoneTracks.length > 0) {
        const microphoneStream = new MediaStream(microphoneTracks);
        const microphoneSource = audioContext.createMediaStreamSource(microphoneStream);
        microphoneSource.connect(recordingAudioDestination);
        microphoneSourceRef.current = microphoneSource;
      }

      const recordedAudioTrack = recordingAudioDestination.stream.getAudioTracks()[0];
      if (!recordedAudioTrack) throw new Error("The workout audio could not be captured.");
      const recordedStream = new MediaStream([captureVideoTrack, recordedAudioTrack]);
      const mimeType = [
        "video/webm;codecs=vp8,opus",
        "video/webm;codecs=vp9,opus",
        "video/webm",
        "video/mp4;codecs=avc1,mp4a.40.2",
        "video/mp4",
      ].find(
        (type) =>
          typeof MediaRecorder.isTypeSupported === "function" &&
          MediaRecorder.isTypeSupported(type),
      );
      const recorder = new MediaRecorder(recordedStream, mimeType ? { mimeType } : undefined);

      recordingChunksRef.current = [];
      captureVideoTrackRef.current = captureVideoTrack;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordingChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        setRecordingError("Recording stopped unexpectedly. Your video may be incomplete.");
      };
      recorder.onstop = () => {
        const chunks = recordingChunksRef.current;
        const videoType = recorder.mimeType || "video/webm";
        const videoBlob = new Blob(chunks, { type: videoType });
        const videoUrl = URL.createObjectURL(videoBlob);
        const fileExtension = videoType.includes("mp4") ? "mp4" : "webm";
        const timestamp = new Date().toISOString().replace(/[.:]/g, "-");

        captureVideoTrackRef.current?.stop();
        captureVideoTrackRef.current = null;
        cleanupRecordingAudio();
        recordingBlobRef.current = videoBlob;
        recordingMimeRef.current = videoType;
        recordingUrlRef.current = videoUrl;
        setSavedToAndroid(false);
        setRecordingName(`emomcam-${timestamp}.${fileExtension}`);
        setRecordingUrl(videoUrl);
        setPhase("complete");
        mediaRecorderRef.current = null;
      };

      elapsedBeforeStartRef.current = 0;
      lastBeepIndexRef.current = 0;
      setElapsedMilliseconds(0);
      mediaRecorderRef.current = recorder;
      recorder.start(250);

      if (countdownEnabled) {
        countdownStartedAtRef.current = performance.now();
        countdownRemainingRef.current = COUNTDOWN_DURATION_SECONDS;
        sessionStartedAtRef.current = null;
        setCountdownRemaining(COUNTDOWN_DURATION_SECONDS);
        setPhase("countdown");
      } else {
        countdownStartedAtRef.current = null;
        sessionStartedAtRef.current = performance.now();
        setPhase("recording");
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "The recording could not be started.";
      setRecordingError(message);
      captureVideoTrackRef.current?.stop();
      captureVideoTrackRef.current = null;
      cleanupRecordingAudio();
      setPhase("ready");
      sessionStartedAtRef.current = null;
      countdownStartedAtRef.current = null;
    } finally {
      setIsStarting(false);
    }
  };

  const handlePause = () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state !== "recording") return;

    const startedAt = sessionStartedAtRef.current;
    if (startedAt !== null) {
      elapsedBeforeStartRef.current += performance.now() - startedAt;
      setElapsedMilliseconds(elapsedBeforeStartRef.current);
    }

    sessionStartedAtRef.current = null;
    recorder.pause();
    setPhase("paused");
  };

  const handleResume = () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state !== "paused") return;

    sessionStartedAtRef.current = performance.now();
    recorder.resume();
    setPhase("recording");
  };

  const handleFinish = () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === "inactive") return;

    const startedAt = sessionStartedAtRef.current;
    if (startedAt !== null) {
      elapsedBeforeStartRef.current += performance.now() - startedAt;
      setElapsedMilliseconds(elapsedBeforeStartRef.current);
    }

    countdownStartedAtRef.current = null;
    sessionStartedAtRef.current = null;
    setPhase("finishing");
    recorder.stop();
  };

  const handleNewRecording = () => {
    releaseRecordingUrl();
    setRecordingError(null);
    setElapsedMilliseconds(0);
    elapsedBeforeStartRef.current = 0;
    lastBeepIndexRef.current = 0;
    countdownStartedAtRef.current = null;
    countdownRemainingRef.current = COUNTDOWN_DURATION_SECONDS;
    setCountdownRemaining(COUNTDOWN_DURATION_SECONDS);
    setPhase("ready");
  };

  const androidBridge =
    typeof window !== "undefined"
      ? (
          window as Window & {
            EmomcamAndroid?: { saveVideo?: (base64: string, mime: string, name: string) => string };
          }
        ).EmomcamAndroid
      : undefined;

  const handleSaveToAndroid = async () => {
    const saveVideo = androidBridge?.saveVideo;
    const blob = recordingBlobRef.current;
    if (!saveVideo || !blob || isSavingToAndroid) return;

    setRecordingError(null);
    setIsSavingToAndroid(true);
    try {
      const base64Data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === "string") resolve(reader.result);
          else reject(new Error("Could not encode workout clip."));
        };
        reader.onerror = () => reject(new Error("Could not read workout clip."));
        reader.readAsDataURL(blob);
      });
      const result = saveVideo(base64Data, recordingMimeRef.current, recordingName);
      if (result === "ok") {
        setSavedToAndroid(true);
      } else {
        setRecordingError(result.replace(/^error:/, "") || "Could not save workout clip.");
      }
    } catch (error) {
      setRecordingError(error instanceof Error ? error.message : "Could not save clip to device.");
    } finally {
      setIsSavingToAndroid(false);
    }
  };

  const handleFlipCamera = async () => {
    if (sessionLocked || phase === "complete") return;
    const nextFacing = cameraFacing === "environment" ? "user" : "environment";
    if (nextFacing === "user") {
      setLensPickerOpen(false);
    }
    setIsStarting(true);
    await openCamera(nextFacing);
    setIsStarting(false);
  };

  const handleSelectZoom = async (nextZoom: ZoomLevel) => {
    setZoomLevel(nextZoom);
    if (sessionLocked || phase === "complete" || cameraFacing !== "environment") {
      return;
    }

    const targetLensId = resolveRearLensForZoom(
      rearLenses,
      activeCameraDeviceId,
      lensPresetMap,
      nextZoom,
    );
    if (targetLensId && targetLensId !== activeCameraDeviceId) {
      setIsStarting(true);
      await openCamera("environment", targetLensId);
      setIsStarting(false);
    }
  };

  const handleSelectRearLens = async (deviceId: string) => {
    if (sessionLocked || phase === "complete") return;
    setIsStarting(true);
    await openCamera("environment", deviceId);
    setIsStarting(false);
  };

  const handleBindLensPreset = async (preset: ZoomPresetKey, deviceId: string) => {
    const nextMap: LensPresetMap = { ...lensPresetMap };
    if (nextMap[preset] === deviceId) {
      delete nextMap[preset];
    } else {
      nextMap[preset] = deviceId;
    }
    setLensPresetMap(nextMap);
    saveLensPresetMap(nextMap);

    const presetZoom = Number(preset) as ZoomLevel;
    if (
      nextMap[preset] === deviceId &&
      !sessionLocked &&
      cameraFacing === "environment" &&
      zoomLevel === presetZoom &&
      activeCameraDeviceId !== deviceId
    ) {
      setIsStarting(true);
      await openCamera("environment", deviceId);
      setIsStarting(false);
    }
  };

  const handleResetLensMap = () => {
    clearLensPresetMap();
    setLensPresetMap({});
  };

  const setInterval = (value: number) => {
    const safeValue = Math.min(MAX_INTERVAL_SECONDS, Math.max(MIN_INTERVAL_SECONDS, value));
    setIntervalSeconds(safeValue);
    setIntervalDraft(String(safeValue));
  };

  const commitIntervalDraft = () => {
    const parsedValue = Number(intervalDraft);
    setInterval(
      Number.isFinite(parsedValue) && parsedValue > 0 ? Math.round(parsedValue) : intervalSeconds,
    );
  };

  const isPlayingClip = phase === "complete" && recordingUrl !== null;
  const hasOpticalWide =
    (cameraCapabilities.minZoom !== null && cameraCapabilities.minZoom <= 0.7) ||
    rearLenses.some((lens) => lens.isLikelyUltraWide);
  const showWideLensPrompt =
    phase === "ready" &&
    cameraFacing === "environment" &&
    zoomLevel === 0.5 &&
    !hasOpticalWide &&
    !lensPresetMap["0.5"];
  const isRoundsMode = timerDisplayMode === "rounds";
  const currentRound = getRoundNumber(elapsedMilliseconds, intervalSeconds);
  const roundRemainingMs = getRoundRemainingMilliseconds(elapsedMilliseconds, intervalSeconds);
  const hudTimerLabel =
    phase === "countdown"
      ? "STARTS IN"
      : phase === "paused"
        ? isRoundsMode
          ? `ROUND ${currentRound} · PAUSED`
          : "SESSION PAUSED"
        : phase === "recording"
          ? isRoundsMode
            ? `ROUND ${currentRound}`
            : "TOTAL TIME"
          : countdownEnabled
            ? isRoundsMode
              ? "READY · 10S · ROUND 1"
              : "READY · 10S COUNTDOWN"
            : isRoundsMode
              ? "READY · ROUND 1"
              : "READY";
  const hudTimerClockMs =
    phase === "countdown"
      ? countdownRemaining * 1_000
      : phase === "ready"
        ? isRoundsMode
          ? intervalSeconds * 1_000
          : 0
        : isRoundsMode
          ? roundRemainingMs
          : elapsedMilliseconds;

  if (!cameraStream) {
    return (
      <main className="setup-screen">
        <header className="setup-header">
          <div className="brand-lockup" aria-label="emomcam">
            <div className="brand-mark" aria-hidden="true">
              <span />
            </div>
            <span className="brand-name">
              emom<span>cam</span>
            </span>
          </div>

          <PWAInstallButton />
        </header>

        <div className="setup-content">
          <section className="setup-card" aria-label="Workout settings">
            <div className="interval-controls">
              <div className="interval-label-row">
                <label htmlFor="interval-seconds" className="field-label">
                  INTERVAL
                </label>
                <span className="next-cue">
                  <b>{formatElapsedTime(intervalSeconds * 1_000)}</b>
                </span>
              </div>

              <div className="interval-stepper">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="stepper-button"
                  aria-label="Decrease beep interval"
                  onClick={() => setInterval(intervalSeconds - 1)}
                  disabled={intervalSeconds <= MIN_INTERVAL_SECONDS}
                >
                  <Minus aria-hidden="true" />
                </Button>
                <Input
                  id="interval-seconds"
                  className="interval-input"
                  type="number"
                  inputMode="numeric"
                  min={MIN_INTERVAL_SECONDS}
                  max={MAX_INTERVAL_SECONDS}
                  step={1}
                  value={intervalDraft}
                  onChange={(event) => setIntervalDraft(event.target.value)}
                  onBlur={commitIntervalDraft}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      commitIntervalDraft();
                      event.currentTarget.blur();
                    }
                  }}
                  aria-label="Beep interval in seconds"
                />
                <span className="interval-unit">SEC</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="stepper-button"
                  aria-label="Increase beep interval"
                  onClick={() => setInterval(intervalSeconds + 1)}
                  disabled={intervalSeconds >= MAX_INTERVAL_SECONDS}
                >
                  <Plus aria-hidden="true" />
                </Button>
              </div>

              <div className="interval-presets" aria-label="Interval presets">
                {SUGGESTED_INTERVALS_SECONDS.map((seconds) => (
                  <Button
                    key={seconds}
                    type="button"
                    variant={intervalSeconds === seconds ? "default" : "secondary"}
                    size="sm"
                    className="preset-button"
                    aria-pressed={intervalSeconds === seconds}
                    onClick={() => setInterval(seconds)}
                  >
                    {seconds === 60 ? "1 min" : `${seconds} sec`}
                  </Button>
                ))}
              </div>
            </div>

            <div className="display-mode-row">
              <div className="sound-copy">
                <span className="sound-icon">
                  <Repeat size={18} aria-hidden="true" />
                </span>
                <p className="sound-title">Timer display</p>
              </div>
              <div className="display-mode-toggle" role="group" aria-label="Timer display mode">
                <button
                  type="button"
                  className={`display-mode-button ${!isRoundsMode ? "display-mode-button-active" : ""}`}
                  aria-pressed={!isRoundsMode}
                  onClick={() => setTimerDisplayMode("total")}
                >
                  Total time
                </button>
                <button
                  type="button"
                  className={`display-mode-button ${isRoundsMode ? "display-mode-button-active" : ""}`}
                  aria-pressed={isRoundsMode}
                  onClick={() => setTimerDisplayMode("rounds")}
                >
                  Rounds
                </button>
              </div>
            </div>

            <div className="countdown-row">
              <div className="sound-copy">
                <span className="sound-icon">
                  <Timer size={18} aria-hidden="true" />
                </span>
                <p className="sound-title">10s start countdown</p>
              </div>
              <Switch
                checked={countdownEnabled}
                onCheckedChange={setCountdownEnabled}
                aria-label="10-second start countdown"
              />
            </div>

            <div className="sound-row">
              <div className="sound-copy">
                <span className="sound-icon">
                  <Volume2 size={18} aria-hidden="true" />
                </span>
                <p className="sound-title">Cue sound</p>
              </div>
              <div className="sound-controls">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="test-tone-button"
                  aria-label="Test interval beep"
                  title="Test interval beep"
                  onClick={() => void handlePreviewTone()}
                >
                  <Play size={16} aria-hidden="true" />
                </Button>
                <Switch
                  checked={beepsEnabled}
                  onCheckedChange={setBeepsEnabled}
                  aria-label="Interval beeps enabled"
                />
              </div>
            </div>

            <div className="sound-options">
              <div className="sound-choice">
                <span className="field-label" id="cue-sound-label">
                  SOUND
                </span>
                <Select
                  value={cueSound}
                  onValueChange={(value) => {
                    if (CUE_SOUNDS.some((sound) => sound.value === value)) {
                      setCueSound(value as CueSound);
                    }
                  }}
                >
                  <SelectTrigger
                    aria-labelledby="cue-sound-label"
                    aria-label="Beep sound"
                    className="sound-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CUE_SOUNDS.map((sound) => (
                      <SelectItem key={sound.value} value={sound.value}>
                        {sound.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="volume-choice">
                <Volume2 size={16} aria-hidden="true" />
                <Slider
                  value={[Math.round(cueVolume * 100)]}
                  min={0}
                  max={100}
                  step={5}
                  aria-label="Cue volume"
                  onValueChange={(values) => setCueVolume((values[0] ?? 75) / 100)}
                />
                <span className="volume-value">{Math.round(cueVolume * 100)}%</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="max-volume-button"
                  disabled={cueVolume === 1}
                  onClick={() => setCueVolume(1)}
                >
                  Max
                </Button>
              </div>
            </div>
          </section>
        </div>

        <footer className="setup-cta-bar">
          {cameraError && (
            <p className="recording-error" role="alert">
              <AlertCircle size={16} aria-hidden="true" />
              <span>{cameraError}</span>
            </p>
          )}
          {recordingError && (
            <p className="recording-error" role="alert">
              <AlertCircle size={16} aria-hidden="true" />
              <span>{recordingError}</span>
            </p>
          )}

          <Button
            type="button"
            size="lg"
            className="main-action"
            onClick={() => void handleEnableCamera()}
            disabled={isStarting}
          >
            <Camera size={20} aria-hidden="true" />
            <span>{isStarting ? "Opening camera…" : "Enable camera"}</span>
          </Button>
        </footer>
      </main>
    );
  }

  return (
    <main className={`camera-stage${isPlayingClip ? " camera-stage-complete" : ""}`}>
      {isPlayingClip ? (
        <video
          className="camera-stage-video"
          src={recordingUrl}
          controls
          playsInline
          aria-label="Recorded workout with timer overlay"
        />
      ) : (
        <canvas
          ref={previewCanvasRef}
          className="camera-stage-canvas"
          role="img"
          aria-label="Live camera preview with timer overlay"
        />
      )}

      <video
        ref={sourceVideoRef}
        className="camera-source"
        muted
        autoPlay
        playsInline
        aria-hidden="true"
        onPlaying={() => setCameraReady(true)}
        onPause={() => setCameraReady(false)}
      />

      <header className="camera-hud-top">
        <div className="camera-hud-left">
          {!sessionLocked && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="hud-chip-button"
              onClick={closeCamera}
              aria-label="Back to setup"
            >
              <ArrowLeft size={16} aria-hidden="true" />
              <span>Setup</span>
            </Button>
          )}

          <div className="hud-status-badge" aria-live="polite">
            <span
              className={`status-pip ${
                phase === "recording" || phase === "countdown"
                  ? "status-pip-live"
                  : cameraReady
                    ? "status-pip-ready"
                    : ""
              }`}
            />
            <span>
              {phase === "recording" || phase === "countdown"
                ? "REC"
                : phase === "paused"
                  ? "PAUSED"
                  : phase === "complete"
                    ? "DONE"
                    : `${intervalSeconds}S · ${isRoundsMode ? "ROUNDS" : "TOTAL"}`}
            </span>
          </div>
        </div>

        {!isPlayingClip && (
          <div className="camera-hud-actions">
            {!sessionLocked && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="hud-chip-button"
                onClick={() => {
                  if (cameraFacing === "environment") {
                    void refreshRearLenses();
                  }
                  setLensPickerOpen((open) => !open);
                }}
                aria-expanded={lensPickerOpen}
                aria-label="Camera lenses"
              >
                <SlidersHorizontal size={16} aria-hidden="true" />
                <span>Lenses</span>
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="icon"
              className="hud-icon-button"
              onClick={() => void handleFlipCamera()}
              disabled={sessionLocked || isStarting}
              aria-label="Flip camera"
              title="Flip camera"
            >
              <FlipHorizontal size={18} aria-hidden="true" />
            </Button>
          </div>
        )}
      </header>

      <footer className="camera-hud-bottom">
        {!isPlayingClip && (
          <section className="camera-hud-timer" aria-live="off">
            <div className="hud-timer-meta">
              <span className="preview-overlay-label">{hudTimerLabel}</span>
              {phase === "recording" && (isRoundsMode || beepsEnabled) && (
                <span className="hud-next-cue">
                  {isRoundsMode
                    ? `TOTAL ${formatElapsedTime(elapsedMilliseconds)}`
                    : `NEXT ${formatElapsedTime(nextBeepIn)}`}
                </span>
              )}
            </div>
            <div className="hud-timer-clock">{formatElapsedTime(hudTimerClockMs)}</div>
          </section>
        )}

        {!isPlayingClip && showWideLensPrompt && (
          <div className="lens-hint-row">
            {rearLenses.length > 1 ? (
              <button
                type="button"
                className="lens-hint-button"
                onClick={() => {
                  void refreshRearLenses();
                  setLensPickerOpen(true);
                }}
              >
                Pick 0.5× lens
              </button>
            ) : (
              <p className="lens-hint-text">Single rear lens active</p>
            )}
          </div>
        )}

        {!isPlayingClip && (
          <div className="hud-zoom-group" role="group" aria-label="Camera zoom">
            {ZOOM_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`hud-zoom-button ${zoomLevel === option.value ? "hud-zoom-button-active" : ""}`}
                onClick={() => void handleSelectZoom(option.value)}
                aria-pressed={zoomLevel === option.value}
                aria-label={option.ariaLabel}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}

        {cameraError && !sessionLocked && (
          <div className="hud-alert" role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            <span>{cameraError}</span>
          </div>
        )}
        {recordingError && (
          <div className="hud-alert" role="alert">
            <AlertCircle size={16} aria-hidden="true" />
            <span>{recordingError}</span>
          </div>
        )}

        {phase === "ready" && (
          <div className="hud-shutter-row">
            <Button
              type="button"
              variant="destructive"
              size="icon"
              className="camera-shutter-button"
              aria-label="Start recording"
              title="Start recording"
              disabled={isStarting || !cameraReady}
              onClick={() => void handleStart()}
            >
              <Circle aria-hidden="true" />
            </Button>
          </div>
        )}

        {phase === "countdown" && (
          <div className="hud-shutter-row">
            <Button
              type="button"
              variant="destructive"
              size="icon"
              className="camera-shutter-button"
              aria-label="Stop recording"
              title="Stop recording"
              onClick={handleFinish}
            >
              <Square aria-hidden="true" />
            </Button>
          </div>
        )}

        {(phase === "recording" || phase === "paused") && (
          <div className="hud-active-row">
            <Button
              type="button"
              variant="secondary"
              size="lg"
              className="hud-pause-button"
              onClick={phase === "recording" ? handlePause : handleResume}
            >
              {phase === "recording" ? (
                <Pause size={19} aria-hidden="true" />
              ) : (
                <Play size={19} aria-hidden="true" />
              )}
              <span>{phase === "recording" ? "Pause" : "Resume"}</span>
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="icon"
              className="camera-shutter-button"
              aria-label="Stop recording"
              title="Stop recording"
              onClick={handleFinish}
            >
              <Square aria-hidden="true" />
            </Button>
          </div>
        )}

        {phase === "finishing" && (
          <div className="hud-shutter-row">
            <Button type="button" size="lg" className="main-action" disabled>
              Saving clip…
            </Button>
          </div>
        )}

        {phase === "complete" && (
          <div className="hud-complete-sheet">
            <div className="clip-ready-copy">
              <span className="clip-ready-icon">
                <Check size={16} aria-hidden="true" />
              </span>
              <div>
                <p className="clip-ready-title">Clip ready</p>
                <p className="clip-ready-subtitle">{formatElapsedTime(elapsedMilliseconds)}</p>
              </div>
            </div>
            <div className="hud-complete-actions">
              {recordingUrl &&
                (androidBridge?.saveVideo ? (
                  <Button
                    type="button"
                    size="lg"
                    className="download-action"
                    disabled={isSavingToAndroid || savedToAndroid}
                    onClick={() => void handleSaveToAndroid()}
                  >
                    {savedToAndroid ? (
                      <Check size={18} aria-hidden="true" />
                    ) : (
                      <Download size={18} aria-hidden="true" />
                    )}
                    <span>
                      {savedToAndroid
                        ? "Saved to Movies"
                        : isSavingToAndroid
                          ? "Saving…"
                          : "Save to device"}
                    </span>
                  </Button>
                ) : (
                  <Button asChild type="button" size="lg" className="download-action">
                    <a href={recordingUrl} download={recordingName}>
                      <Download size={18} aria-hidden="true" />
                      Save to device
                    </a>
                  </Button>
                ))}
              <Button
                type="button"
                variant="secondary"
                className="new-recording-action"
                onClick={handleNewRecording}
              >
                <RotateCcw size={16} aria-hidden="true" />
                New recording
              </Button>
            </div>
          </div>
        )}
      </footer>

      {lensPickerOpen && !sessionLocked && !isPlayingClip && (
        <>
          <button
            type="button"
            className="lens-sheet-backdrop"
            aria-label="Close camera lenses"
            onClick={() => setLensPickerOpen(false)}
          />
          <section
            className="camera-lens-sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Camera lenses"
          >
            <div className="lens-sheet-handle" aria-hidden="true" />
            <div className="lens-sheet-header">
              <div>
                <h2 className="lens-sheet-title">Camera lenses</h2>
                <p className="lens-sheet-meta">{formatCapabilitySummary(cameraCapabilities)}</p>
              </div>
              <div className="lens-sheet-header-actions">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="lens-sheet-icon-btn"
                  aria-label="Refresh lenses"
                  onClick={() => void refreshRearLenses()}
                >
                  <RotateCcw size={16} aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="lens-sheet-icon-btn"
                  aria-label="Close lenses"
                  onClick={() => setLensPickerOpen(false)}
                >
                  <X size={18} aria-hidden="true" />
                </Button>
              </div>
            </div>

            {cameraFacing === "user" ? (
              <div className="lens-sheet-empty">
                <p>Switch to the rear camera to preview and assign 0.5×, 1×, and 3× lenses.</p>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="lens-sheet-switch-btn"
                  onClick={() => void handleFlipCamera()}
                  disabled={isStarting}
                >
                  Switch to rear camera
                </Button>
              </div>
            ) : rearLenses.length === 0 ? (
              <div className="lens-sheet-empty">
                <p>No rear lenses listed yet. Tap refresh to scan available cameras.</p>
              </div>
            ) : (
              <>
                <p className="lens-sheet-caption">
                  Tap a lens to preview it live, then bind it to 0.5×, 1×, or 3×.
                </p>
                <div className="lens-sheet-list">
                  {rearLenses.map((lens) => {
                    const isActive = activeCameraDeviceId === lens.deviceId;
                    return (
                      <div key={lens.deviceId} className="lens-sheet-row">
                        <button
                          type="button"
                          className={`lens-row-select ${isActive ? "lens-row-select-active" : ""}`}
                          aria-pressed={isActive}
                          disabled={isStarting}
                          onClick={() => void handleSelectRearLens(lens.deviceId)}
                        >
                          <span className="lens-row-name">{lens.label}</span>
                          {isActive && <span className="lens-row-state">Active</span>}
                        </button>
                        <div
                          className="lens-preset-buttons"
                          role="group"
                          aria-label={`Assign ${lens.label}`}
                        >
                          {(["0.5", "1", "3"] as const).map((preset) => {
                            const isBound = lensPresetMap[preset] === lens.deviceId;
                            return (
                              <button
                                key={preset}
                                type="button"
                                className={`lens-preset-button ${isBound ? "lens-preset-button-active" : ""}`}
                                aria-pressed={isBound}
                                aria-label={`Assign ${lens.label} to ${preset}×`}
                                disabled={isStarting}
                                onClick={() => void handleBindLensPreset(preset, lens.deviceId)}
                              >
                                {preset}×
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {Object.keys(lensPresetMap).length > 0 && (
                  <div className="lens-sheet-footer">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="lens-sheet-reset-btn"
                      onClick={handleResetLensMap}
                    >
                      Reset saved lenses
                    </Button>
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}
    </main>
  );
}
