import { AndroidWideFeed, canUseNativeWide, NATIVE_WIDE } from "@/lib/android-wide";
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
  Share2,
  SlidersHorizontal,
  Square,
  Timer,
  Volume2,
  X,
} from "lucide-react";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  applyCameraZoom,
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
  createMediaRecorderWithFallback,
  finalizeRecordingBlob,
  normalizeRecordingMimeType,
  selectRecordingMimeType,
  VIDEO_BITRATE_BY_PRESET,
  type VideoBitratePreset,
} from "@/lib/video-recording";
import {
  AUDIO_CAPTURE_CONSTRAINTS,
  CUE_SOUNDS,
  type CueSound,
  createRecordingAudioMix,
  ensureRunningAudioContext,
  runWithResumedAudioContext,
  scheduleCountdownBeep,
  scheduleCueTone,
} from "@/lib/workout-audio";
import {
  COUNTDOWN_DURATION_SECONDS,
  formatElapsedTime,
  getBeepIndex,
  getCountdownRemainingSeconds,
  getMillisecondsUntilNextBeep,
  getRoundNumber,
  getRoundRemainingMilliseconds,
  getWorkRestStatus,
  isTargetRoundsComplete,
  MAX_INTERVAL_SECONDS,
  MIN_INTERVAL_SECONDS,
  SUGGESTED_INTERVALS_SECONDS,
  type TimerDisplayMode,
  type WorkoutMode,
} from "@/lib/workout-timer";

type SessionPhase = "ready" | "countdown" | "recording" | "paused" | "finishing" | "complete";

type ZoomLevel = 0.5 | 1 | 3;

const ZOOM_OPTIONS: { value: ZoomLevel; label: string; ariaLabel: string }[] = [
  { value: 0.5, label: "0.5×", ariaLabel: "0.5x wide framing" },
  { value: 1, label: "1×", ariaLabel: "1x normal framing" },
  { value: 3, label: "3×", ariaLabel: "3x zoomed in" },
];

const CAPTURE_WIDTH = 1080;
const CAPTURE_HEIGHT = 1920;
const SETTINGS_STORAGE_KEY = "emomcam.settings.v1";

interface PersistedWorkoutSettings {
  intervalSeconds: number;
  beepsEnabled: boolean;
  countdownEnabled: boolean;
  timerDisplayMode: TimerDisplayMode;
  cueSound: CueSound;
  cueVolume: number;
  workoutMode: WorkoutMode;
  restSeconds: number;
  targetRounds: number | null;
  videoBitratePreset: VideoBitratePreset;
}

const DEFAULT_WORKOUT_SETTINGS: PersistedWorkoutSettings = {
  intervalSeconds: 60,
  beepsEnabled: true,
  countdownEnabled: false,
  timerDisplayMode: "total",
  cueSound: "school-bell",
  cueVolume: 0.75,
  workoutMode: "emom",
  restSeconds: 0,
  targetRounds: null,
  videoBitratePreset: "high",
};

function loadWorkoutSettings(): PersistedWorkoutSettings {
  if (typeof window === "undefined") return DEFAULT_WORKOUT_SETTINGS;
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_WORKOUT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<PersistedWorkoutSettings>;
    return {
      intervalSeconds:
        typeof parsed.intervalSeconds === "number" &&
        Number.isFinite(parsed.intervalSeconds) &&
        parsed.intervalSeconds >= MIN_INTERVAL_SECONDS &&
        parsed.intervalSeconds <= MAX_INTERVAL_SECONDS
          ? Math.round(parsed.intervalSeconds)
          : DEFAULT_WORKOUT_SETTINGS.intervalSeconds,
      beepsEnabled:
        typeof parsed.beepsEnabled === "boolean"
          ? parsed.beepsEnabled
          : DEFAULT_WORKOUT_SETTINGS.beepsEnabled,
      countdownEnabled:
        typeof parsed.countdownEnabled === "boolean"
          ? parsed.countdownEnabled
          : DEFAULT_WORKOUT_SETTINGS.countdownEnabled,
      timerDisplayMode:
        parsed.timerDisplayMode === "total" || parsed.timerDisplayMode === "rounds"
          ? parsed.timerDisplayMode
          : DEFAULT_WORKOUT_SETTINGS.timerDisplayMode,
      cueSound: CUE_SOUNDS.some((s) => s.value === parsed.cueSound)
        ? (parsed.cueSound as CueSound)
        : DEFAULT_WORKOUT_SETTINGS.cueSound,
      cueVolume:
        typeof parsed.cueVolume === "number" &&
        Number.isFinite(parsed.cueVolume) &&
        parsed.cueVolume >= 0 &&
        parsed.cueVolume <= 1
          ? parsed.cueVolume
          : DEFAULT_WORKOUT_SETTINGS.cueVolume,
      workoutMode:
        parsed.workoutMode === "emom" || parsed.workoutMode === "interval"
          ? parsed.workoutMode
          : DEFAULT_WORKOUT_SETTINGS.workoutMode,
      restSeconds:
        typeof parsed.restSeconds === "number" &&
        Number.isFinite(parsed.restSeconds) &&
        parsed.restSeconds >= 0 &&
        parsed.restSeconds <= MAX_INTERVAL_SECONDS
          ? Math.round(parsed.restSeconds)
          : DEFAULT_WORKOUT_SETTINGS.restSeconds,
      targetRounds:
        typeof parsed.targetRounds === "number" &&
        Number.isFinite(parsed.targetRounds) &&
        parsed.targetRounds >= 1
          ? Math.round(parsed.targetRounds)
          : null,
      videoBitratePreset:
        parsed.videoBitratePreset === "standard" || parsed.videoBitratePreset === "high"
          ? parsed.videoBitratePreset
          : DEFAULT_WORKOUT_SETTINGS.videoBitratePreset,
    };
  } catch {
    return DEFAULT_WORKOUT_SETTINGS;
  }
}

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
  const [initialSettings] = useState<PersistedWorkoutSettings>(() => loadWorkoutSettings());
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraFacing, setCameraFacing] = useState<"environment" | "user">("environment");
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [phase, setPhase] = useState<SessionPhase>("ready");
  const [intervalSeconds, setIntervalSeconds] = useState(initialSettings.intervalSeconds);
  const [intervalDraft, setIntervalDraft] = useState(String(initialSettings.intervalSeconds));
  const [workoutMode, setWorkoutMode] = useState<WorkoutMode>(initialSettings.workoutMode);
  const [restSeconds, setRestSeconds] = useState(initialSettings.restSeconds);
  const [targetRounds, setTargetRounds] = useState<number | null>(initialSettings.targetRounds);
  const [videoBitratePreset, setVideoBitratePreset] = useState<VideoBitratePreset>(
    initialSettings.videoBitratePreset,
  );
  const [beepsEnabled, setBeepsEnabled] = useState(initialSettings.beepsEnabled);
  const [countdownEnabled, setCountdownEnabled] = useState(initialSettings.countdownEnabled);
  const [countdownRemaining, setCountdownRemaining] = useState(COUNTDOWN_DURATION_SECONDS);
  const [timerDisplayMode, setTimerDisplayMode] = useState<TimerDisplayMode>(
    initialSettings.timerDisplayMode,
  );
  const [zoomLevel, setZoomLevel] = useState<ZoomLevel>(1);
  const [cueSound, setCueSound] = useState<CueSound>(initialSettings.cueSound);
  const [cueVolume, setCueVolume] = useState(initialSettings.cueVolume);
  const [elapsedMilliseconds, setElapsedMilliseconds] = useState(0);
  const [isStarting, setIsStarting] = useState(false);
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null);
  const [recordingName, setRecordingName] = useState("emomcam-workout.mp4");
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const [isSavingToAndroid, setIsSavingToAndroid] = useState(false);
  const [savedToAndroid, setSavedToAndroid] = useState(false);
  const [clipExported, setClipExported] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [rearLenses, setRearLenses] = useState<DetectedCameraLens[]>([]);
  const [activeCameraDeviceId, setActiveCameraDeviceId] = useState<string | null>(null);
  const [switchingLensId, setSwitchingLensId] = useState<string | null>(null);
  const [lensSwitchError, setLensSwitchError] = useState<string | null>(null);
  const [lensPresetMap, setLensPresetMap] = useState<LensPresetMap>(() => loadLensPresetMap());
  const [lensPickerOpen, setLensPickerOpen] = useState(false);
  const [cameraCapabilities, setCameraCapabilities] = useState<CameraStreamCapabilities>({
    width: 0,
    height: 0,
    minZoom: null,
    maxZoom: null,
    currentZoom: null,
  });

  const wideFeed = useRef<AndroidWideFeed | null>(null);
  const sourceVideoRef = useRef<HTMLVideoElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const activeCameraDeviceIdRef = useRef<string | null>(null);
  const cameraFacingRef = useRef(cameraFacing);
  const zoomLevelRef = useRef<ZoomLevel>(zoomLevel);
  const appliedHardwareZoomRef = useRef(1);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const captureVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const recordingAudioDestinationRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const recordingAudioCleanupRef = useRef<(() => void) | null>(null);
  const recordingUrlRef = useRef<string | null>(null);
  const recordingBlobRef = useRef<Blob | null>(null);
  const recordingMimeRef = useRef("video/mp4");
  const mediaActiveStartedAtRef = useRef<number | null>(null);
  const mediaAccumulatedMsRef = useRef(0);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const sessionStartedAtRef = useRef<number | null>(null);
  const elapsedBeforeStartRef = useRef(0);
  const lastBeepIndexRef = useRef(0);
  const preScheduledBeepIndexRef = useRef(0);
  const lastWorkRestPhaseRef = useRef<"work" | "rest">("work");
  const countdownStartedAtRef = useRef<number | null>(null);
  const countdownRemainingRef = useRef(COUNTDOWN_DURATION_SECONDS);
  const beepsEnabledRef = useRef(beepsEnabled);
  const countdownEnabledRef = useRef(countdownEnabled);
  const cueSoundRef = useRef(cueSound);
  const cueVolumeRef = useRef(cueVolume);
  const timerSnapshotRef = useRef({
    elapsedMilliseconds: 0,
    intervalSeconds: initialSettings.intervalSeconds,
    phase: "ready" as SessionPhase,
    countdownRemaining: COUNTDOWN_DURATION_SECONDS,
    timerDisplayMode: initialSettings.timerDisplayMode,
    workoutMode: initialSettings.workoutMode,
    restSeconds: initialSettings.restSeconds,
    targetRounds: initialSettings.targetRounds,
  });

  cameraFacingRef.current = cameraFacing;
  zoomLevelRef.current = zoomLevel;
  beepsEnabledRef.current = beepsEnabled;
  countdownEnabledRef.current = countdownEnabled;
  cueSoundRef.current = cueSound;
  cueVolumeRef.current = cueVolume;
  timerSnapshotRef.current = {
    elapsedMilliseconds,
    intervalSeconds,
    phase,
    countdownRemaining,
    timerDisplayMode,
    workoutMode,
    restSeconds,
    targetRounds,
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const payload: PersistedWorkoutSettings = {
        intervalSeconds,
        beepsEnabled,
        countdownEnabled,
        timerDisplayMode,
        cueSound,
        cueVolume,
        workoutMode,
        restSeconds,
        targetRounds,
        videoBitratePreset,
      };
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or private browsing write failures.
    }
  }, [
    beepsEnabled,
    countdownEnabled,
    cueSound,
    cueVolume,
    intervalSeconds,
    restSeconds,
    targetRounds,
    timerDisplayMode,
    videoBitratePreset,
    workoutMode,
  ]);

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
    setClipExported(false);
    setConfirmDiscardOpen(false);
    setRecordingUrl(null);
  }, []);

  const cleanupRecordingAudio = useCallback(() => {
    recordingAudioCleanupRef.current?.();
    recordingAudioCleanupRef.current = null;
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
    const context = await ensureRunningAudioContext(audioContextRef.current);
    audioContextRef.current = context;
    return context;
  }, []);

  const playCountdownBeep = useCallback((delaySeconds = 0) => {
    runWithResumedAudioContext(audioContextRef.current, (activeContext) => {
      scheduleCountdownBeep(
        activeContext,
        cueVolumeRef.current,
        recordingAudioDestinationRef.current,
        delaySeconds,
      );
    });
  }, []);

  const playTone = useCallback((delaySeconds = 0) => {
    runWithResumedAudioContext(audioContextRef.current, (activeContext) => {
      scheduleCueTone(
        activeContext,
        cueSoundRef.current,
        cueVolumeRef.current,
        recordingAudioDestinationRef.current,
        delaySeconds,
      );
    });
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
            minZoom?: number;
            isTelephoto?: boolean;
          }>;
          detected = detected.map((lens) => {
            const match = lens.rawLabel.match(/camera2\s*(\d+)/i);
            const camId = match?.[1];
            const spec = camId ? specs.find((item) => item.cameraId === camId) : undefined;
            if (!spec) return lens;
            const isSeparateUltraWide = Boolean(spec.isUltraWide) && (spec.minZoom ?? 1) >= 1;
            return {
              ...lens,
              isLikelyUltraWide: lens.isLikelyUltraWide || isSeparateUltraWide,
              isLikelyTelephoto: lens.isLikelyTelephoto || Boolean(spec.isTelephoto),
              label: isSeparateUltraWide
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
      setLensSwitchError(null);
      setCameraReady(false);

      const previousStream = cameraStreamRef.current;
      const previousDeviceId = activeCameraDeviceIdRef.current;
      const previousFacing = cameraFacingRef.current;
      const liveAudioTracks = previousStream
        ? previousStream.getAudioTracks().filter((track) => track.readyState !== "ended")
        : [];
      const canReuseAudio = liveAudioTracks.length > 0 && typeof MediaStream === "function";

      // Android Camera HAL typically allows only one active rear sensor per tab; detach the
      // video element sink and release the current video track before requesting another lens.
      if (previousStream) {
        if (sourceVideoRef.current && sourceVideoRef.current.srcObject === previousStream) {
          sourceVideoRef.current.srcObject = null;
        }
        previousStream.getVideoTracks().forEach((track) => track.stop());
        if (!canReuseAudio) {
          previousStream.getAudioTracks().forEach((track) => track.stop());
        }
      }

      if (wideFeed.current) {
        await wideFeed.current.stop();
        wideFeed.current = null;
        setZoomLevel(1);
      }

      const requestStream = async (
        targetFacing: "environment" | "user",
        targetDeviceId?: string,
        withIdealResolution = true,
        includeAudio = !canReuseAudio,
      ) => {
        const videoConstraints: MediaTrackConstraints = targetDeviceId
          ? withIdealResolution
            ? {
                deviceId: { exact: targetDeviceId },
                width: { ideal: 2160 },
                height: { ideal: 3840 },
              }
            : { deviceId: { exact: targetDeviceId } }
          : withIdealResolution
            ? {
                facingMode: { ideal: targetFacing },
                width: { ideal: 2160 },
                height: { ideal: 3840 },
              }
            : { facingMode: { ideal: targetFacing } };

        const audioConstraints: boolean | MediaTrackConstraints = includeAudio
          ? withIdealResolution
            ? AUDIO_CAPTURE_CONSTRAINTS
            : true
          : false;

        try {
          return await navigator.mediaDevices.getUserMedia({
            video: videoConstraints,
            audio: audioConstraints,
          });
        } catch (audioConstraintErr) {
          const errName = audioConstraintErr instanceof Error ? audioConstraintErr.name : "";
          if (includeAudio && withIdealResolution && errName === "OverconstrainedError") {
            return navigator.mediaDevices.getUserMedia({
              video: videoConstraints,
              audio: true,
            });
          }
          throw audioConstraintErr;
        }
      };

      const isHalBusyError = (err: unknown) => {
        const name = err instanceof Error ? err.name : "";
        return name === "NotReadableError" || name === "TrackStartError" || name === "AbortError";
      };

      const acquireWithRetry = async (
        targetFacing: "environment" | "user",
        targetDeviceId?: string,
      ) => {
        try {
          return await requestStream(targetFacing, targetDeviceId, true);
        } catch (firstError) {
          const errorName = firstError instanceof Error ? firstError.name : "";
          if (errorName === "NotAllowedError" || errorName === "SecurityError") {
            throw firstError;
          }
          if (isHalBusyError(firstError)) {
            await new Promise((resolve) => window.setTimeout(resolve, 150));
            try {
              return await requestStream(targetFacing, targetDeviceId, true);
            } catch (busyError) {
              if (!isHalBusyError(busyError)) {
                throw busyError;
              }
              await new Promise((resolve) => window.setTimeout(resolve, 300));
            }
          }
          try {
            return await requestStream(targetFacing, targetDeviceId, false);
          } catch (secondError) {
            if (canReuseAudio) {
              return await requestStream(targetFacing, targetDeviceId, false, true);
            }
            throw secondError;
          }
        }
      };

      try {
        if (explicitDeviceId === NATIVE_WIDE) {
          const feed = new AndroidWideFeed();
          wideFeed.current = feed;
          await feed.start(() => {
            if (wideFeed.current !== feed) return;
            setCameraReady(false);
            setCameraError("Wide camera interrupted. Switch back to 1×.");
          });
          // The recorder already captures the composited canvas. Keep its original
          // microphone stream, and draw native frames in place of the video tag.
          const audio = new MediaStream(liveAudioTracks);
          cameraStreamRef.current = audio;
          setCameraStream(audio);
          activeCameraDeviceIdRef.current = NATIVE_WIDE;
          setActiveCameraDeviceId(NATIVE_WIDE);
          setCameraCapabilities({
            width: feed.image!.naturalWidth, height: feed.image!.naturalHeight,
            minZoom: null, maxZoom: null, currentZoom: null,
          });
          setCameraReady(true);
          return true;
        }
        let nextStream = await acquireWithRetry(facing, explicitDeviceId);

        if (canReuseAudio && nextStream.getAudioTracks().length === 0) {
          nextStream = new MediaStream([...nextStream.getVideoTracks(), ...liveAudioTracks]);
        }

        const nextTrack = nextStream.getVideoTracks()[0];
        if (nextTrack) {
          await upgradeTrackToMaxPortraitResolution(nextTrack);
        }

        appliedHardwareZoomRef.current = 1;
        cameraStreamRef.current = nextStream;
        setCameraStream(nextStream);
        setCameraFacing(facing);

        const settingsDeviceId =
          typeof nextTrack?.getSettings === "function"
            ? (nextTrack.getSettings().deviceId ?? null)
            : null;
        const resolvedDeviceId = settingsDeviceId || explicitDeviceId || null;
        activeCameraDeviceIdRef.current = resolvedDeviceId;
        setActiveCameraDeviceId(resolvedDeviceId);
        setCameraCapabilities(readTrackCapabilities(nextTrack));

        if (explicitDeviceId && settingsDeviceId && settingsDeviceId !== explicitDeviceId) {
          setLensSwitchError("The browser kept the active sensor instead of switching lenses.");
        }

        if (facing === "environment") {
          void refreshRearLenses();
        }
        return !explicitDeviceId || !settingsDeviceId || settingsDeviceId === explicitDeviceId;
      } catch (error) {
        if (explicitDeviceId === NATIVE_WIDE) {
          await wideFeed.current?.stop();
          wideFeed.current = null;
        }
        if ((explicitDeviceId || previousDeviceId === NATIVE_WIDE) && previousStream) {
          setLensSwitchError(
            "That rear lens could not be opened. Restored your previous lens.",
          );
          try {
            let fallbackStream = await acquireWithRetry(
              previousFacing,
              previousDeviceId && previousDeviceId !== NATIVE_WIDE && previousDeviceId !== explicitDeviceId
                ? previousDeviceId
                : undefined,
            );
            if (canReuseAudio && fallbackStream.getAudioTracks().length === 0) {
              fallbackStream = new MediaStream([
                ...fallbackStream.getVideoTracks(),
                ...liveAudioTracks,
              ]);
            }
            const fallbackTrack = fallbackStream.getVideoTracks()[0];
            appliedHardwareZoomRef.current = 1;
            cameraStreamRef.current = fallbackStream;
            setCameraStream(fallbackStream);
            setCameraFacing(previousFacing);
            const fallbackId =
              (typeof fallbackTrack?.getSettings === "function"
                ? (fallbackTrack.getSettings().deviceId ?? null)
                : null) ||
              (previousDeviceId === NATIVE_WIDE ? null : previousDeviceId) ||
              null;
            activeCameraDeviceIdRef.current = fallbackId;
            setActiveCameraDeviceId(fallbackId);
            setCameraCapabilities(readTrackCapabilities(fallbackTrack));
            return false;
          } catch {
            // Fall through to standard error reporting if even recovery fails.
          }
        }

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
    void wideFeed.current?.stop();
    wideFeed.current = null;
    setZoomLevel(1);
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    activeCameraDeviceIdRef.current = null;
    setActiveCameraDeviceId(null);
    setCameraStream(null);
    setCameraReady(false);
    setCameraError(null);
    setLensSwitchError(null);
    setRecordingError(null);
    setLensPickerOpen(false);
    setElapsedMilliseconds(0);
    elapsedBeforeStartRef.current = 0;
    lastBeepIndexRef.current = 0;
    setPhase("ready");
  }, [releaseRecordingUrl, sessionLocked]);

  useEffect(() => {
    const video = sourceVideoRef.current;
    if (!video || !cameraStream || wideFeed.current) return;

    video.srcObject = cameraStream;
    void video
      .play()
      .then(() => {
        setCameraReady(true);
      })
      .catch(() => {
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
      const { minZoom, maxZoom } = readTrackCapabilities(videoTrack);
      const presetDevice = cameraFacing === "environment"
        ? resolveRearLensForZoom(rearLenses, activeCameraDeviceId, lensPresetMap, zoomLevel)
        : null;
      const usingPhysicalPreset =
        zoomLevel !== 1 && presetDevice !== null && presetDevice === activeCameraDeviceId;
      let reportedZoom: number | null = null;

      if (
        minZoom !== null &&
        maxZoom !== null &&
        typeof videoTrack.applyConstraints === "function"
      ) {
        const target = Math.min(maxZoom, Math.max(minZoom, usingPhysicalPreset ? 1 : zoomLevel));
        reportedZoom = await applyCameraZoom(videoTrack, target);
      }

      if (cancelled) return;
      appliedHardwareZoomRef.current =
        (reportedZoom && reportedZoom > 0 ? reportedZoom : 1) *
        (usingPhysicalPreset && zoomLevel === 3 ? 3 : 1);
      setCameraCapabilities(readTrackCapabilities(videoTrack));

      if (zoomLevel === 0.5 && !usingPhysicalPreset &&
          (reportedZoom === null || reportedZoom > 0.7)) {
        setZoomLevel(1);
        setLensSwitchError("The browser couldn’t activate 0.5× ultra-wide. Staying at 1×.");
      }
    };

    void syncZoom();

    return () => {
      cancelled = true;
    };
  }, [activeCameraDeviceId, cameraFacing, cameraStream, lensPresetMap, rearLenses, zoomLevel]);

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

      const wide = wideFeed.current?.image;
      if (wide) {
        const rect = computePortraitZoomDrawRect(
          width, height, wide.naturalWidth, wide.naturalHeight, 0.5,
        );
        context.drawImage(wide, rect.drawX, rect.drawY, rect.drawnWidth, rect.drawnHeight);
      } else if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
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
          previewReady: true,
          countdownEnabled: countdownEnabledRef.current,
          workoutMode: snapshot.workoutMode,
          restSeconds: snapshot.restSeconds,
          targetRounds: snapshot.targetRounds,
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
      const handleVisibilityChange = () => {
        if (document.visibilityState === "visible") {
          void ensureAudioContext().catch(() => {});
        }
      };
      document.addEventListener("visibilitychange", handleVisibilityChange);
      return () => {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      };
    }
    releaseWakeLock();
    return undefined;
  }, [ensureAudioContext, phase, releaseWakeLock, requestWakeLock]);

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

    const cycleSeconds =
      workoutMode === "interval" && restSeconds > 0
        ? intervalSeconds + restSeconds
        : intervalSeconds;

    const tick = () => {
      const startedAt = sessionStartedAtRef.current;
      if (startedAt === null) return;

      const elapsed = elapsedBeforeStartRef.current + performance.now() - startedAt;
      setElapsedMilliseconds(elapsed);

      if (workoutMode === "interval" && restSeconds > 0) {
        const status = getWorkRestStatus(elapsed, intervalSeconds, restSeconds);
        if (status.phase !== lastWorkRestPhaseRef.current) {
          lastWorkRestPhaseRef.current = status.phase;
          if (beepsEnabled) {
            if (status.phase === "work") {
              playTone();
            } else {
              playCountdownBeep();
            }
          }
        }
      } else {
        const beepIndex = getBeepIndex(elapsed, intervalSeconds);
        const msUntilNext = getMillisecondsUntilNextBeep(elapsed, intervalSeconds);
        if (
          beepsEnabled &&
          msUntilNext <= 75 &&
          preScheduledBeepIndexRef.current < beepIndex + 1 &&
          (audioContextRef.current?.currentTime ?? 0) > 0
        ) {
          preScheduledBeepIndexRef.current = beepIndex + 1;
          playTone(msUntilNext / 1_000);
        }
        if (beepIndex > lastBeepIndexRef.current) {
          lastBeepIndexRef.current = beepIndex;
          if (beepsEnabled && preScheduledBeepIndexRef.current < beepIndex) {
            preScheduledBeepIndexRef.current = beepIndex;
            playTone();
          }
        }
      }

      if (isTargetRoundsComplete(elapsed, cycleSeconds, targetRounds)) {
        const recorder = mediaRecorderRef.current;
        if (recorder && recorder.state !== "inactive") {
          handleFinish();
        }
      }
    };

    tick();
    const timerId = window.setInterval(tick, 50);
    return () => window.clearInterval(timerId);
  }, [beepsEnabled, intervalSeconds, phase, playCountdownBeep, playTone, restSeconds, targetRounds, workoutMode]);

  useEffect(
    () => () => {
      releaseWakeLock();
      void wideFeed.current?.stop();
      wideFeed.current = null;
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
      await ensureAudioContext().catch(() => {});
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
      const audioContext = await ensureAudioContext();
      if (typeof canvas.captureStream !== "function" || typeof MediaRecorder !== "function") {
        throw new Error("Video recording is not supported by this browser.");
      }

      releaseRecordingUrl();
      cleanupRecordingAudio();
      const canvasStream = canvas.captureStream(30);
      const videoTracks = canvasStream.getVideoTracks();
      const captureVideoTrack = videoTracks[0];
      if (!captureVideoTrack) throw new Error("The workout video could not be captured.");

      const audioMix = createRecordingAudioMix(audioContext, cameraStream.getAudioTracks());
      recordingAudioDestinationRef.current = audioMix.destination;
      recordingAudioCleanupRef.current = audioMix.cleanup;

      const recordedAudioTrack = audioMix.destination.stream.getAudioTracks()[0];
      if (!recordedAudioTrack) throw new Error("The workout audio could not be captured.");
      const recordedStream = new MediaStream([captureVideoTrack, recordedAudioTrack]);
      const selectedMimeType = selectRecordingMimeType(MediaRecorder.isTypeSupported);
      const recorder = createMediaRecorderWithFallback(
        recordedStream,
        selectedMimeType,
        VIDEO_BITRATE_BY_PRESET[videoBitratePreset],
      );

      recordingChunksRef.current = [];
      captureVideoTrackRef.current = captureVideoTrack;
      mediaAccumulatedMsRef.current = 0;
      mediaActiveStartedAtRef.current = performance.now();

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordingChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        setRecordingError("Recording stopped unexpectedly. Your video may be incomplete.");
      };
      recorder.onstop = () => {
        const chunks = recordingChunksRef.current;
        const { containerMimeType, fileExtension } = normalizeRecordingMimeType(
          recorder.mimeType,
          selectedMimeType,
        );
        const mediaStartedAt = mediaActiveStartedAtRef.current;
        const totalMediaMs =
          mediaAccumulatedMsRef.current +
          (mediaStartedAt !== null ? Math.max(0, performance.now() - mediaStartedAt) : 0);
        mediaActiveStartedAtRef.current = null;

        captureVideoTrackRef.current?.stop();
        captureVideoTrackRef.current = null;
        cleanupRecordingAudio();
        mediaRecorderRef.current = null;

        void finalizeRecordingBlob(chunks, containerMimeType, totalMediaMs)
          .then((videoBlob) => {
            if (videoBlob.size === 0) {
              setRecordingError("No video data was recorded. Please try again.");
              setPhase("ready");
              return;
            }
            const videoUrl = URL.createObjectURL(videoBlob);
            const timestamp = new Date().toISOString().replace(/[.:]/g, "-");
            recordingBlobRef.current = videoBlob;
            recordingMimeRef.current = containerMimeType;
            recordingUrlRef.current = videoUrl;
            setSavedToAndroid(false);
            setRecordingName(`emomcam-${timestamp}.${fileExtension}`);
            setRecordingUrl(videoUrl);
            setPhase("complete");
          })
          .catch(() => {
            setRecordingError("Could not finalize the recorded video.");
            setPhase("ready");
          });
      };

      elapsedBeforeStartRef.current = 0;
      lastBeepIndexRef.current = 0;
      preScheduledBeepIndexRef.current = 0;
      lastWorkRestPhaseRef.current = "work";
      setElapsedMilliseconds(0);
      mediaRecorderRef.current = recorder;
      recorder.start(1000);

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
      mediaActiveStartedAtRef.current = null;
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

    const now = performance.now();
    const startedAt = sessionStartedAtRef.current;
    if (startedAt !== null) {
      elapsedBeforeStartRef.current += now - startedAt;
      setElapsedMilliseconds(elapsedBeforeStartRef.current);
    }
    const mediaStartedAt = mediaActiveStartedAtRef.current;
    if (mediaStartedAt !== null) {
      mediaAccumulatedMsRef.current += Math.max(0, now - mediaStartedAt);
      mediaActiveStartedAtRef.current = null;
    }

    sessionStartedAtRef.current = null;
    recorder.pause();
    setPhase("paused");
  };

  const handleResume = () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state !== "paused") return;

    void ensureAudioContext().catch(() => {});
    const now = performance.now();
    sessionStartedAtRef.current = now;
    mediaActiveStartedAtRef.current = now;
    recorder.resume();
    setPhase("recording");
  };

  const handleFinish = () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === "inactive") return;

    const now = performance.now();
    const startedAt = sessionStartedAtRef.current;
    if (startedAt !== null) {
      elapsedBeforeStartRef.current += now - startedAt;
      setElapsedMilliseconds(elapsedBeforeStartRef.current);
    }
    const mediaStartedAt = mediaActiveStartedAtRef.current;
    if (mediaStartedAt !== null) {
      mediaAccumulatedMsRef.current += Math.max(0, now - mediaStartedAt);
      mediaActiveStartedAtRef.current = null;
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
    preScheduledBeepIndexRef.current = 0;
    lastWorkRestPhaseRef.current = "work";
    countdownStartedAtRef.current = null;
    countdownRemainingRef.current = COUNTDOWN_DURATION_SECONDS;
    setCountdownRemaining(COUNTDOWN_DURATION_SECONDS);
    setConfirmDiscardOpen(false);
    setPhase("ready");
  };

  const androidBridge =
    typeof window !== "undefined"
      ? (
          window as Window & {
            EmomcamAndroid?: {
              saveVideo?: (base64: string, mime: string, name: string) => string;
              beginVideoSave?: (mime: string, name: string) => string;
              appendVideoChunk?: (uploadId: string, base64Chunk: string) => string;
              finishVideoSave?: (uploadId: string) => string;
              cancelVideoSave?: (uploadId: string) => void;
            };
          }
        ).EmomcamAndroid
      : undefined;

  const blobSliceToBase64 = (chunk: Blob) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          const commaIndex = reader.result.indexOf(",");
          resolve(commaIndex >= 0 ? reader.result.substring(commaIndex + 1) : reader.result);
        } else {
          reject(new Error("Could not encode workout clip."));
        }
      };
      reader.onerror = () => reject(new Error("Could not read workout clip."));
      reader.readAsDataURL(chunk);
    });

  const handleSaveToAndroid = async () => {
    const bridge = androidBridge;
    const blob = recordingBlobRef.current;
    if (!bridge || !blob || isSavingToAndroid) return;

    setRecordingError(null);
    setIsSavingToAndroid(true);
    try {
      if (
        typeof bridge.beginVideoSave === "function" &&
        typeof bridge.appendVideoChunk === "function" &&
        typeof bridge.finishVideoSave === "function"
      ) {
        const uploadId = bridge.beginVideoSave(recordingMimeRef.current, recordingName);
        if (!uploadId || uploadId.startsWith("error:")) {
          setRecordingError(uploadId?.replace(/^error:/, "") || "Could not start clip export.");
          return;
        }
        try {
          const chunkSize = 1_500_000;
          for (let offset = 0; offset < blob.size; offset += chunkSize) {
            const slice = blob.slice(offset, Math.min(blob.size, offset + chunkSize));
            const chunkBase64 = await blobSliceToBase64(slice);
            const appendRes = bridge.appendVideoChunk(uploadId, chunkBase64);
            if (appendRes !== "ok") {
              throw new Error(appendRes.replace(/^error:/, "") || "Could not write clip chunk.");
            }
          }
          const result = bridge.finishVideoSave(uploadId);
          if (result === "ok") {
            setSavedToAndroid(true);
            setClipExported(true);
          } else {
            setRecordingError(result.replace(/^error:/, "") || "Could not save workout clip.");
          }
        } catch (chunkErr) {
          bridge.cancelVideoSave?.(uploadId);
          throw chunkErr;
        }
        return;
      }

      if (!bridge.saveVideo) return;
      const base64Data = await blobSliceToBase64(blob);
      const result = bridge.saveVideo(base64Data, recordingMimeRef.current, recordingName);
      if (result === "ok") {
        setSavedToAndroid(true);
        setClipExported(true);
      } else {
        setRecordingError(result.replace(/^error:/, "") || "Could not save workout clip.");
      }
    } catch (error) {
      setRecordingError(error instanceof Error ? error.message : "Could not save clip to device.");
    } finally {
      setIsSavingToAndroid(false);
    }
  };

  const canWebShareClip =
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof File === "function";

  const handleShareClip = async () => {
    const blob = recordingBlobRef.current;
    if (!blob || !canWebShareClip) return;
    try {
      const file = new File([blob], recordingName, { type: recordingMimeRef.current });
      const canShareFiles =
        typeof navigator.canShare !== "function" || navigator.canShare({ files: [file] });
      await navigator.share(
        canShareFiles
          ? { title: "emomcam workout", files: [file] }
          : { title: "emomcam workout", text: `Workout clip (${formatElapsedTime(elapsedMilliseconds)})` },
      );
      setClipExported(true);
    } catch (error) {
      if (error instanceof Error && error.name !== "AbortError") {
        setRecordingError("Sharing was not completed.");
      }
    }
  };

  const handleFlipCamera = async () => {
    if (sessionLocked || phase === "complete") return;
    const nextFacing = cameraFacing === "environment" ? "user" : "environment";
    if (nextFacing === "user") {
      setLensPickerOpen(false);
    }
    setIsStarting(true);
    if (await openCamera(nextFacing)) setZoomLevel(1);
    setIsStarting(false);
  };

  const handleSelectZoom = async (nextZoom: ZoomLevel) => {
    setLensSwitchError(null);
    if (phase === "complete") return;
    const activeId = activeCameraDeviceIdRef.current;
    const availableLenses = nextZoom === 0.5 && cameraFacing === "environment" &&
      !sessionLocked && rearLenses.length === 0 ? await refreshRearLenses() : rearLenses;
    const targetLensId = cameraFacing === "environment"
      ? resolveRearLensForZoom(availableLenses, activeId, lensPresetMap, nextZoom)
      : null;
    const canZoomWide = cameraFacing === "environment" &&
      cameraCapabilities.minZoom !== null && cameraCapabilities.minZoom <= 0.7;
    if (activeId === NATIVE_WIDE) {
      if (nextZoom === 0.5 && wideFeed.current?.image) return;
      if (sessionLocked) {
        setLensSwitchError("Finish recording before switching the ultra-wide camera.");
        return;
      }
      setIsStarting(true);
      try {
        if (await openCamera("environment", targetLensId ?? undefined)) {
          setZoomLevel(nextZoom === 0.5 ? 1 : nextZoom);
        }
      } finally {
        setIsStarting(false);
      }
      return;
    }
    if (nextZoom === 0.5 && cameraFacing === "environment" && !sessionLocked &&
        canUseNativeWide() && !targetLensId) {
      setIsStarting(true);
      try {
        // WebView sometimes advertises zoom but silently ignores values below 1.
        const track = cameraStreamRef.current?.getVideoTracks()[0];
        if (canZoomWide && track && typeof track.applyConstraints === "function") {
          const actual = await applyCameraZoom(track, Math.max(0.5, cameraCapabilities.minZoom ?? 0.5));
          if (actual !== null && actual > 0 && actual <= 0.7) {
            setZoomLevel(0.5);
            return;
          }
        }
        if (await openCamera("environment", NATIVE_WIDE)) {
          setZoomLevel(0.5);
        } else {
          setZoomLevel(1);
          setLensSwitchError("Android couldn’t open an ultra-wide camera. Try selecting a rear lens in Lenses.");
        }
      } finally {
        setIsStarting(false);
      }
      return;
    }
    if (nextZoom === 0.5 && !canZoomWide &&
        (!targetLensId || (sessionLocked && targetLensId !== activeId))) {
      setLensSwitchError(
        cameraFacing === "user"
          ? "Switch to the rear camera to use 0.5× ultra-wide."
          : sessionLocked
            ? "Choose the ultra-wide lens before recording."
            : "This browser hasn’t exposed a 0.5× lens. Select a rear lens in Lenses if one is available.",
      );
      if (!sessionLocked && cameraFacing === "environment" && availableLenses.length > 1) {
        setLensPickerOpen(true);
      }
      return;
    }

    if (targetLensId && targetLensId !== activeId && !sessionLocked) {
      setIsStarting(true);
      setSwitchingLensId(targetLensId);
      try {
        if (await openCamera("environment", targetLensId)) setZoomLevel(nextZoom);
      } finally {
        setSwitchingLensId(null);
        setIsStarting(false);
      }
    } else if (!sessionLocked || !targetLensId || targetLensId === activeId) {
      setZoomLevel(nextZoom);
    } else {
      setLensSwitchError("Choose a different physical lens before recording.");
    }
  };

  const handleSelectRearLens = async (deviceId: string) => {
    if (sessionLocked || phase === "complete") return;
    setIsStarting(true);
    setSwitchingLensId(deviceId);
    try {
      if (await openCamera("environment", deviceId)) setZoomLevel(1);
    } finally {
      setSwitchingLensId(null);
      setIsStarting(false);
    }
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
    if (nextMap[preset] === deviceId && !sessionLocked && cameraFacing === "environment") {
      if (activeCameraDeviceId !== deviceId) {
        setIsStarting(true);
        setSwitchingLensId(deviceId);
        try {
          if (await openCamera("environment", deviceId)) setZoomLevel(presetZoom);
        } finally {
          setSwitchingLensId(null);
          setIsStarting(false);
        }
      } else {
        setZoomLevel(presetZoom);
      }
    }
  };

  const handleResetLensMap = () => {
    if (wideFeed.current) void openCamera("environment");
    clearLensPresetMap();
    setLensPresetMap({});
    setZoomLevel(1);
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
    canUseNativeWide() ||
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

            <div className="display-mode-row">
              <div className="sound-copy">
                <span className="sound-icon">
                  <Timer size={18} aria-hidden="true" />
                </span>
                <p className="sound-title">Workout mode</p>
              </div>
              <div className="display-mode-toggle" role="group" aria-label="Workout mode">
                <button
                  type="button"
                  className={`display-mode-button ${workoutMode === "emom" ? "display-mode-button-active" : ""}`}
                  aria-pressed={workoutMode === "emom"}
                  onClick={() => setWorkoutMode("emom")}
                >
                  EMOM
                </button>
                <button
                  type="button"
                  className={`display-mode-button ${workoutMode === "interval" ? "display-mode-button-active" : ""}`}
                  aria-pressed={workoutMode === "interval"}
                  onClick={() => {
                    setWorkoutMode("interval");
                    if (restSeconds === 0) setRestSeconds(20);
                  }}
                >
                  Work / Rest
                </button>
              </div>
            </div>

            {workoutMode === "interval" && (
              <div className="display-mode-row">
                <div className="sound-copy">
                  <p className="sound-title">Rest seconds</p>
                </div>
                <div className="display-mode-toggle" role="group" aria-label="Rest duration presets">
                  {[10, 15, 20, 30].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      className={`display-mode-button ${restSeconds === sec ? "display-mode-button-active" : ""}`}
                      aria-pressed={restSeconds === sec}
                      onClick={() => setRestSeconds(sec)}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="display-mode-row">
              <div className="sound-copy">
                <p className="sound-title">Target rounds</p>
              </div>
              <div className="display-mode-toggle" role="group" aria-label="Target rounds limit">
                {([null, 5, 10, 12] as const).map((cap) => (
                  <button
                    key={cap ?? "unlimited"}
                    type="button"
                    className={`display-mode-button ${targetRounds === cap ? "display-mode-button-active" : ""}`}
                    aria-pressed={targetRounds === cap}
                    onClick={() => setTargetRounds(cap)}
                  >
                    {cap === null ? "∞" : `${cap}R`}
                  </button>
                ))}
              </div>
            </div>

            <div className="display-mode-row">
              <div className="sound-copy">
                <p className="sound-title">Video bitrate</p>
              </div>
              <div className="display-mode-toggle" role="group" aria-label="Video bitrate preset">
                {(["high", "standard"] as const).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    className={`display-mode-button ${videoBitratePreset === preset ? "display-mode-button-active" : ""}`}
                    aria-pressed={videoBitratePreset === preset}
                    onClick={() => setVideoBitratePreset(preset)}
                  >
                    {preset === "high" ? "High (6M)" : "Std (3M)"}
                  </button>
                ))}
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
    <main className={`camera-stage${isPlayingClip ? " camera-stage-complete" : " camera-stage-live"}`}>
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
        onPause={() => { if (!wideFeed.current) setCameraReady(false); }}
      />

      <header className="camera-hud-top">
        <div className="camera-hud-left">
          {!sessionLocked && (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="hud-chip-button"
                disabled={isStarting}
                onClick={closeCamera}
                aria-label="Back to setup"
              >
                <ArrowLeft size={16} aria-hidden="true" />
                <span>Setup</span>
              </Button>

              <div className="hud-status-badge" aria-live="polite">
                <span className={`status-pip ${cameraReady ? "status-pip-ready" : ""}`} />
                <span>
                  {phase === "complete"
                    ? "DONE"
                    : `${intervalSeconds}S · ${isRoundsMode ? "ROUNDS" : "TOTAL"}`}
                </span>
              </div>
            </>
          )}
        </div>

        {!isPlayingClip && (
          <div className="camera-hud-actions">
            {sessionLocked && (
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
                      : "SAVING"}
                </span>
              </div>
            )}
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
                disabled={isStarting}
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
          <section
            className="camera-hud-timer camera-hud-timer-sr"
            aria-live="off"
          >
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
              <p className="lens-hint-text">No ultra-wide lens detected on this device</p>
            )}
          </div>
        )}

        {!isPlayingClip && (
          <div className="hud-zoom-group" role="group" aria-label="Camera zoom">
            {ZOOM_OPTIONS.map((option) => {
              const isWideUnavailable =
                option.value === 0.5 &&
                cameraFacing === "environment" &&
                !hasOpticalWide &&
                !lensPresetMap["0.5"];
              return (
                <button
                  key={option.value}
                  type="button"
                  className={`hud-zoom-button ${zoomLevel === option.value ? "hud-zoom-button-active" : ""} ${isWideUnavailable ? "hud-zoom-wide-unavailable" : ""}`}
                  disabled={isStarting}
                  onClick={() => void handleSelectZoom(option.value)}
                  aria-pressed={zoomLevel === option.value}
                  aria-label={option.ariaLabel}
                  title={isWideUnavailable ? "Requires ultra-wide lens or manual lens selection" : option.ariaLabel}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        )}

        {lensSwitchError && !lensPickerOpen && !isPlayingClip && (
          <p className="lens-hint-text" role="status">{lensSwitchError}</p>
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
            {confirmDiscardOpen && (
              <div className="discard-confirm-row" role="alertdialog" aria-label="Discard unsaved clip confirmation">
                <span>Discard unsaved clip?</span>
                <div className="discard-confirm-buttons">
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={handleNewRecording}
                  >
                    Discard
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setConfirmDiscardOpen(false)}
                  >
                    Keep
                  </Button>
                </div>
              </div>
            )}
            <div className="hud-complete-actions">
              {recordingUrl &&
                (androidBridge?.saveVideo || androidBridge?.beginVideoSave ? (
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
                    <a
                      href={recordingUrl}
                      download={recordingName}
                      onClick={() => setClipExported(true)}
                    >
                      <Download size={18} aria-hidden="true" />
                      Save to device
                    </a>
                  </Button>
                ))}
              {recordingUrl && canWebShareClip && (
                <Button
                  type="button"
                  size="lg"
                  variant="secondary"
                  className="download-action"
                  onClick={() => void handleShareClip()}
                >
                  <Share2 size={18} aria-hidden="true" />
                  <span>Share clip</span>
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                className="new-recording-action"
                onClick={() => {
                  if (recordingUrl && !clipExported && !savedToAndroid) {
                    setConfirmDiscardOpen(true);
                  } else {
                    handleNewRecording();
                  }
                }}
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

            {lensSwitchError && (
              <p className="lens-sheet-error" role="alert">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{lensSwitchError}</span>
              </p>
            )}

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
                  {rearLenses.length > 1
                    ? "Tap a lens to preview it live, then bind it to 0.5×, 1×, or 3×."
                    : cameraCapabilities.minZoom !== null && cameraCapabilities.minZoom <= 0.7
                      ? `Chrome zooms from ${Number(cameraCapabilities.minZoom.toFixed(1))}× to ${Number((cameraCapabilities.maxZoom ?? 1).toFixed(1))}× through this rear lens automatically.`
                      : "This browser exposes only one rear camera. It may not make the phone’s other lenses available."}
                </p>
                <div className="lens-sheet-list">
                  {rearLenses.map((lens) => {
                    const isActive = activeCameraDeviceId === lens.deviceId;
                    const isSwitchingThis = switchingLensId === lens.deviceId;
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
                          {(isSwitchingThis || isActive) && (
                            <span className="lens-row-state">
                              {isSwitchingThis ? "Opening…" : "Active"}
                            </span>
                          )}
                        </button>
                        {rearLenses.length > 1 && (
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
                        )}
                      </div>
                    );
                  })}
                </div>
                {rearLenses.length > 1 && Object.keys(lensPresetMap).length > 0 && (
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
