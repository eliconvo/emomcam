import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import {
  AlertCircle,
  Camera,
  Check,
  Circle,
  Download,
  FlipHorizontal,
  Headphones,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Square,
  Volume2,
  ZoomOut,
} from "lucide-react";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  COUNTDOWN_DURATION_SECONDS,
  formatElapsedTime,
  getCountdownRemainingSeconds,
  getBeepIndex,
  getMillisecondsUntilNextBeep,
  MAX_INTERVAL_SECONDS,
  MIN_INTERVAL_SECONDS,
  SUGGESTED_INTERVALS_SECONDS,
} from "@/lib/workout-timer";

type SessionPhase = "ready" | "countdown" | "recording" | "paused" | "finishing" | "complete";

type CueSound = "foghorn" | "buzzer" | "school-bell" | "airhorn";

const CUE_SOUNDS: { value: CueSound; label: string }[] = [
  { value: "foghorn", label: "Foghorn" },
  { value: "buzzer", label: "Buzzer" },
  { value: "school-bell", label: "School bell" },
  { value: "airhorn", label: "Airhorn" },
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

function WorkoutRecorder() {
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
  const [zoomLevel, setZoomLevel] = useState<0.5 | 1>(1);
  const [cueSound, setCueSound] = useState<CueSound>("school-bell");
  const [cueVolume, setCueVolume] = useState(0.75);
  const [elapsedMilliseconds, setElapsedMilliseconds] = useState(0);
  const [isStarting, setIsStarting] = useState(false);
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null);
  const [recordingName, setRecordingName] = useState("emomcam-workout.webm");
  const [recordingError, setRecordingError] = useState<string | null>(null);

  const sourceVideoRef = useRef<HTMLVideoElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const captureVideoTrackRef = useRef<MediaStreamTrack | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const recordingAudioDestinationRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const microphoneSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const recordingUrlRef = useRef<string | null>(null);
  const sessionStartedAtRef = useRef<number | null>(null);
  const elapsedBeforeStartRef = useRef(0);
  const lastBeepIndexRef = useRef(0);
  const countdownStartedAtRef = useRef<number | null>(null);
  const countdownRemainingRef = useRef(COUNTDOWN_DURATION_SECONDS);
  const timerSnapshotRef = useRef({
    elapsedMilliseconds: 0,
    intervalSeconds: 60,
    phase: "ready" as SessionPhase,
    countdownRemaining: COUNTDOWN_DURATION_SECONDS,
  });

  timerSnapshotRef.current = { elapsedMilliseconds, intervalSeconds, phase, countdownRemaining };

  const sessionLocked = phase === "countdown" || phase === "recording" || phase === "paused" || phase === "finishing";
  const nextBeepIn = getMillisecondsUntilNextBeep(elapsedMilliseconds, intervalSeconds);
  const cameraStatus = cameraStream
    ? phase === "recording"
      ? "RECORDING"
      : phase === "countdown"
        ? "COUNTDOWN"
        : phase === "paused"
          ? "PAUSED"
          : phase === "complete"
            ? "CLIP READY"
            : "CAMERA READY"
    : "CAMERA OFF";

  const releaseRecordingUrl = useCallback(() => {
    if (recordingUrlRef.current) {
      URL.revokeObjectURL(recordingUrlRef.current);
      recordingUrlRef.current = null;
    }
    setRecordingUrl(null);
  }, []);

  const cleanupRecordingAudio = useCallback(() => {
    microphoneSourceRef.current?.disconnect();
    microphoneSourceRef.current = null;
    recordingAudioDestinationRef.current?.stream.getTracks().forEach((track) => track.stop());
    recordingAudioDestinationRef.current = null;
  }, []);

  const openCamera = useCallback(async (facing: "environment" | "user" = cameraFacing) => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError("Camera access needs a secure browser connection. Open this page over HTTPS and try again.");
      return false;
    }

    setCameraError(null);
    setCameraReady(false);

    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
          video: {
          facingMode: { ideal: facing },
          width: { ideal: 1080 },
          height: { ideal: 1920 },
        },
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      const previousStream = cameraStreamRef.current;
      cameraStreamRef.current = nextStream;
      setCameraStream(nextStream);
      setCameraFacing(facing);
      previousStream?.getTracks().forEach((track) => track.stop());
      return true;
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "";
      if (errorName === "NotAllowedError" || errorName === "SecurityError") {
        setCameraError("Allow camera and microphone access in your browser settings, then try again.");
      } else if (errorName === "NotFoundError" || errorName === "DevicesNotFoundError") {
        setCameraError("A camera and microphone could not be found on this device.");
      } else if (errorName === "NotReadableError" || errorName === "TrackStartError") {
        setCameraError("The camera is already in use by another app. Close it and try again.");
      } else {
        setCameraError("The camera could not be opened. Check your browser permissions and try again.");
      }
      return false;
    }
  }, [cameraFacing]);

  useEffect(() => {
    const video = sourceVideoRef.current;
    if (!video || !cameraStream) return;

    video.srcObject = cameraStream;
    void video.play().catch(() => {
      setCameraError("The camera preview could not start. Tap Enable camera to try again.");
    });
  }, [cameraStream]);

  useEffect(() => {
    const canvas = previewCanvasRef.current;
    const video = sourceVideoRef.current;
    const context = canvas?.getContext("2d", { alpha: false });
    if (!canvas || !video || !context || !cameraStream) return;

    canvas.width = CAPTURE_WIDTH;
    canvas.height = CAPTURE_HEIGHT;

    const styles = window.getComputedStyle(document.documentElement);
    const cameraFill = styles.getPropertyValue("--camera-fill").trim();
    const cameraOverlay = styles.getPropertyValue("--camera-overlay").trim();
    const cameraForeground = styles.getPropertyValue("--camera-foreground").trim();
    const cameraAccent = styles.getPropertyValue("--camera-accent").trim();
    let frameId = 0;

    const drawFrame = () => {
      const width = canvas.width;
      const height = canvas.height;
      context.fillStyle = cameraFill;
      context.fillRect(0, 0, width, height);

      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
        const scale = Math.max(width / video.videoWidth, height / video.videoHeight) * zoomLevel;
        const drawnWidth = video.videoWidth * scale;
        const drawnHeight = video.videoHeight * scale;
        context.drawImage(
          video,
          (width - drawnWidth) / 2,
          (height - drawnHeight) / 2,
          drawnWidth,
          drawnHeight,
        );
      }

      const snapshot = timerSnapshotRef.current;
      if (snapshot.phase !== "ready") {
        const overlayTop = height - 250;
        context.fillStyle = cameraOverlay;
        context.fillRect(44, overlayTop, width - 88, 210);

        context.fillStyle = cameraAccent;
        context.font = "600 25px sans-serif";
        context.textAlign = "left";
        context.fillText(
          snapshot.phase === "countdown"
            ? "STARTS IN"
            : snapshot.phase === "paused"
              ? "SESSION PAUSED"
              : "ROUND TIME",
          78,
          overlayTop + 51,
        );

        context.fillStyle = cameraForeground;
        context.font = "700 78px ui-monospace, monospace";
        context.fillText(
          formatElapsedTime(
            snapshot.phase === "countdown"
              ? snapshot.countdownRemaining * 1_000
              : snapshot.elapsedMilliseconds,
          ),
          76,
          overlayTop + 136,
        );

        context.font = "600 23px sans-serif";
        context.fillText("emomcam", 78, overlayTop + 178);

        if (snapshot.phase === "recording") {
          context.fillStyle = cameraAccent;
          context.beginPath();
          context.arc(width - 91, 77, 12, 0, Math.PI * 2);
          context.fill();
        }
      }

      frameId = window.requestAnimationFrame(drawFrame);
    };

    drawFrame();
    return () => window.cancelAnimationFrame(frameId);
  }, [cameraStream, zoomLevel]);

  useEffect(() => {
    if (phase !== "countdown") return;

    const countdownStartedAt = countdownStartedAtRef.current;
    if (countdownStartedAt === null) return;

    playCountdownBeep();
    const timerId = window.setInterval(() => {
      const elapsedMilliseconds = performance.now() - countdownStartedAt;
      const remainingSeconds = getCountdownRemainingSeconds(elapsedMilliseconds);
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
        setPhase("recording");
      }
    }, 50);

    return () => window.clearInterval(timerId);
  }, [phase, cueVolume]);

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
  }, [beepsEnabled, intervalSeconds, phase]);

  useEffect(() => () => {
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    captureVideoTrackRef.current?.stop();
    cleanupRecordingAudio();
    if (audioContextRef.current && audioContextRef.current.state !== "closed") {
      void audioContextRef.current.close();
    }
    if (recordingUrlRef.current) URL.revokeObjectURL(recordingUrlRef.current);
  }, [cleanupRecordingAudio]);

  const ensureAudioContext = useCallback(async () => {
    if (typeof window.AudioContext !== "function") {
      throw new Error("Audio playback is not supported in this browser.");
    }

    if (!audioContextRef.current || audioContextRef.current.state === "closed") {
      audioContextRef.current = new window.AudioContext();
    }

    if (audioContextRef.current.state === "suspended") {
      await audioContextRef.current.resume();
    }

    return audioContextRef.current;
  }, []);

  function playTone() {
    const context = audioContextRef.current;
    if (!context || context.state !== "running") return;

    const startedAt = context.currentTime;
    const soundProfiles: Record<CueSound, { duration: number; notes: { frequency: number; type: OscillatorType; level: number }[] }> = {
      foghorn: {
        duration: 1.25,
        notes: [
          { frequency: 98, type: "sawtooth", level: 0.52 },
          { frequency: 147, type: "sawtooth", level: 0.32 },
        ],
      },
      buzzer: {
        duration: 0.58,
        notes: [
          { frequency: 220, type: "square", level: 0.42 },
          { frequency: 277, type: "square", level: 0.2 },
        ],
      },
      "school-bell": {
        duration: 0.82,
        notes: [
          { frequency: 880, type: "sine", level: 0.44 },
          { frequency: 1_174.66, type: "sine", level: 0.3 },
          { frequency: 1_760, type: "sine", level: 0.16 },
        ],
      },
    };
    const profile = soundProfiles[cueSound];

    for (const note of profile.notes) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const peak = Math.max(0.001, cueVolume * note.level);

      oscillator.type = note.type;
      oscillator.frequency.setValueAtTime(note.frequency, startedAt);
      gain.gain.setValueAtTime(0.001, startedAt);
      gain.gain.exponentialRampToValueAtTime(peak, startedAt + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, startedAt + profile.duration);
      oscillator.connect(gain);
      gain.connect(context.destination);
      if (recordingAudioDestinationRef.current) {
        gain.connect(recordingAudioDestinationRef.current);
      }
      oscillator.start(startedAt);
      oscillator.stop(startedAt + profile.duration + 0.02);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };
    }
  }

  const handlePreviewTone = async () => {
    try {
      await ensureAudioContext();
      playTone();
    } catch {
      setRecordingError("This browser could not play the cue sound.");
    }
  };

  const handleStart = async () => {
    setRecordingError(null);

    if (!cameraStream) {
      setIsStarting(true);
      await openCamera(cameraFacing);
      setIsStarting(false);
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
      const mimeType = ["video/webm;codecs=vp8,opus", "video/webm", "video/mp4"].find((type) =>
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
        recordingUrlRef.current = videoUrl;
        setRecordingName(`emomcam-${timestamp}.${fileExtension}`);
        setRecordingUrl(videoUrl);
        setPhase("complete");
        mediaRecorderRef.current = null;
      };

      sessionStartedAtRef.current = performance.now();
      elapsedBeforeStartRef.current = 0;
      lastBeepIndexRef.current = 0;
      setElapsedMilliseconds(0);
      setPhase("recording");
      mediaRecorderRef.current = recorder;
      recorder.start(250);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The recording could not be started.";
      setRecordingError(message);
      captureVideoTrackRef.current?.stop();
      captureVideoTrackRef.current = null;
      cleanupRecordingAudio();
      setPhase("ready");
      sessionStartedAtRef.current = null;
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
    setPhase("ready");
  };

  const handleFlipCamera = async () => {
    if (sessionLocked || phase === "complete") return;
    setIsStarting(true);
    await openCamera(cameraFacing === "environment" ? "user" : "environment");
    setIsStarting(false);
  };

  const setInterval = (value: number) => {
    const safeValue = Math.min(MAX_INTERVAL_SECONDS, Math.max(MIN_INTERVAL_SECONDS, value));
    setIntervalSeconds(safeValue);
    setIntervalDraft(String(safeValue));
  };

  const commitIntervalDraft = () => {
    const parsedValue = Number(intervalDraft);
    setInterval(Number.isFinite(parsedValue) && parsedValue > 0 ? Math.round(parsedValue) : intervalSeconds);
  };

  const isPlayingClip = phase === "complete" && recordingUrl !== null;
  const actionLabel = "Enable camera";
  const [elapsedMinutes = "00", elapsedSeconds = "00", elapsedHundredths = "00"] =
    formatElapsedTime(elapsedMilliseconds).split(":");

  return (
    <main className="workout-app">
      <header className="app-header">
        <div className="brand-lockup" aria-label="emomcam">
          <div className="brand-mark" aria-hidden="true"><span /></div>
          <span className="brand-name">emom<span>cam</span></span>
        </div>

        <div className="header-status" aria-live="polite">
          <span className={`status-pip ${phase === "recording" ? "status-pip-live" : ""}`} />
          <span>{cameraStatus}</span>
        </div>
      </header>

      <div className="workspace">
        <section className="capture-column" aria-labelledby="capture-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow"><span>01</span> WORKOUT CAMERA</p>
              <h1 id="capture-heading">Set your <span>frame.</span></h1>
            </div>
            {cameraStream && !isPlayingClip && (
              <Button
                className="flip-camera-button"
                variant="secondary"
                size="icon"
                onClick={() => void handleFlipCamera()}
                disabled={sessionLocked || isStarting}
                aria-label="Flip camera"
                title="Flip camera"
              >
                <FlipHorizontal aria-hidden="true" />
              </Button>
            )}
          </div>

          <div className="viewfinder">
            {isPlayingClip ? (
              <video
                className="recorded-video"
                src={recordingUrl}
                controls
                playsInline
                aria-label="Recorded workout with timer overlay"
              />
            ) : cameraStream ? (
              <canvas
                ref={previewCanvasRef}
                className="camera-canvas"
                role="img"
                aria-label="Live camera preview with timer overlay"
              />
            ) : (
              <div className="camera-placeholder" aria-label="Camera preview">
                <div className="camera-grid" aria-hidden="true" />
                <div className="focus-frame" aria-hidden="true">
                  <i /><i /><i /><i />
                  <span className="focus-center" />
                </div>
                <div className="placeholder-copy">
                  <span className="placeholder-icon"><Camera size={21} aria-hidden="true" /></span>
                  <span className="placeholder-title">Camera is ready</span>
                  <span className="placeholder-subtitle">Waiting for permission</span>
                </div>
              </div>
            )}

            <div className="viewfinder-topline">
              <span className={`viewfinder-mode ${phase === "recording" ? "viewfinder-mode-live" : ""}`}>
                <span className="tiny-pip" />
                {phase === "recording" ? "REC" : phase === "complete" ? "SAVED CLIP" : "9:16 PORTRAIT"}
              </span>
              <span className="viewfinder-quality">1080<span> · </span>9:16</span>
            </div>

            {phase === "ready" && cameraStream && (
              <div className="preview-overlay-time" aria-hidden="true">
                <span className="preview-overlay-label">ROUND TIME</span>
                <span className="preview-overlay-clock">00:00</span>
              </div>
            )}

            {phase !== "ready" && !isPlayingClip && (
              <div className="preview-live-status" aria-live="off">
                <span className="preview-overlay-label">{phase === "paused" ? "PAUSED" : "ROUND TIME"}</span>
                <span className="preview-overlay-clock">{formatElapsedTime(elapsedMilliseconds)}</span>
              </div>
            )}

            {cameraStream && !isPlayingClip && (phase === "ready" || phase === "recording" || phase === "paused") && (
              <div className="camera-record-control">
                <Button
                  type="button"
                  variant="destructive"
                  size="icon"
                  className="camera-record-button"
                  aria-label={phase === "ready" ? "Start recording" : "Stop recording"}
                  title={phase === "ready" ? "Start recording" : "Stop recording"}
                  disabled={isStarting}
                  onClick={() => {
                    if (phase === "ready") void handleStart();
                    else handleFinish();
                  }}
                >
                  {phase === "ready" ? <Circle aria-hidden="true" /> : <Square aria-hidden="true" />}
                </Button>
              </div>
            )}

            {cameraError && !sessionLocked && (
              <div className="camera-error" role="alert">
                <AlertCircle size={18} aria-hidden="true" />
                <span>{cameraError}</span>
              </div>
            )}
          </div>

          <div className="camera-readout">
            <span className="camera-readout-left">
              <span className={`status-pip ${cameraStream ? "status-pip-ready" : ""}`} />
              {cameraStream ? (cameraFacing === "environment" ? "BACK CAMERA" : "FRONT CAMERA") : "CAMERA STANDBY"}
            </span>
              <span>{isPlayingClip ? "TIMER BURNED IN" : cameraStream ? "VIDEO + MIC + CUES" : "MIC STANDBY"}</span>
          </div>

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
        </section>

        <aside className="control-column" aria-label="Workout controls">
          <section className="timer-section" aria-labelledby="timer-heading">
            <div className="control-section-heading">
              <div>
                <p className="eyebrow"><span>02</span> INTERVAL CLOCK</p>
                <h2 id="timer-heading">Round timer</h2>
              </div>
              <span className={`timer-state ${phase === "recording" ? "timer-state-live" : ""}`}>
                {phase === "recording" ? "LIVE" : phase === "paused" ? "PAUSED" : phase === "complete" ? "DONE" : "READY"}
              </span>
            </div>

            <div className="timer-readout" aria-live="off" aria-label={`Elapsed time ${formatElapsedTime(elapsedMilliseconds)}`}>
                <span className="timer-digits">{elapsedMinutes}</span>
              <span className="timer-colon">:</span>
                <span className="timer-digits timer-seconds">{elapsedSeconds}</span>
                <span className="timer-colon">:</span>
                <span className="timer-digits timer-hundredths">{elapsedHundredths}</span>
                <span className="timer-unit">MIN<br />SEC<br />1/100</span>
            </div>

            <div className="interval-controls">
              <div className="interval-label-row">
                <label htmlFor="interval-seconds" className="field-label">BEEP EVERY</label>
                <span className="next-cue">NEXT <b>{formatElapsedTime(nextBeepIn)}</b></span>
              </div>

              <div className="interval-stepper">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="stepper-button"
                  aria-label="Decrease beep interval"
                  onClick={() => setInterval(intervalSeconds - 1)}
                  disabled={sessionLocked || intervalSeconds <= MIN_INTERVAL_SECONDS}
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
                  disabled={sessionLocked}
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
                  disabled={sessionLocked || intervalSeconds >= MAX_INTERVAL_SECONDS}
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
                    disabled={sessionLocked}
                    onClick={() => setInterval(seconds)}
                  >
                    {seconds === 60 ? "1 min" : `${seconds} sec`}
                  </Button>
                ))}
              </div>
            </div>

            <div className="sound-row">
              <div className="sound-copy">
                <span className="sound-icon"><Volume2 size={17} aria-hidden="true" /></span>
                <div>
                  <p className="sound-title">Interval beeps</p>
                  <p className="sound-subtitle">One cue, at your set interval</p>
                </div>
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
                  disabled={sessionLocked}
                />
              </div>
            </div>

            <div className="sound-options">
              <div className="sound-choice">
                <span className="field-label" id="cue-sound-label">BEEP SOUND</span>
                <Select
                  value={cueSound}
                  onValueChange={(value) => {
                    if (CUE_SOUNDS.some((sound) => sound.value === value)) {
                      setCueSound(value as CueSound);
                    }
                  }}
                  disabled={sessionLocked}
                >
                  <SelectTrigger aria-labelledby="cue-sound-label" aria-label="Beep sound" className="sound-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CUE_SOUNDS.map((sound) => (
                      <SelectItem key={sound.value} value={sound.value}>{sound.label}</SelectItem>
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
                  disabled={sessionLocked}
                  aria-label="Cue volume"
                  onValueChange={(values) => setCueVolume((values[0] ?? 75) / 100)}
                />
                <span className="volume-value">{Math.round(cueVolume * 100)}%</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="max-volume-button"
                  disabled={sessionLocked || cueVolume === 1}
                  onClick={() => setCueVolume(1)}
                >
                  Max volume
                </Button>
              </div>
            </div>

            <div className="audio-note">
              <Headphones size={16} aria-hidden="true" />
              <span>Interval beeps are included with microphone audio.</span>
            </div>
          </section>

          <section className="session-section" aria-labelledby="session-heading">
            <div className="control-section-heading session-heading-row">
              <div>
                <p className="eyebrow"><span>03</span> CAPTURE</p>
                <h2 id="session-heading">Session control</h2>
              </div>
              {cameraStream && <span className="camera-check"><Check size={14} aria-hidden="true" /> READY</span>}
            </div>

            {recordingError && (
              <p className="recording-error" role="alert"><AlertCircle size={16} aria-hidden="true" />{recordingError}</p>
            )}

            {phase === "ready" && !cameraStream && (
              <Button
                type="button"
                size="lg"
                className="main-action"
                onClick={() => void handleStart()}
                disabled={isStarting || (Boolean(cameraStream) && !cameraReady)}
              >
                <span className="action-icon"><Camera size={20} aria-hidden="true" /></span>
                <span>{isStarting ? "Opening camera…" : actionLabel}</span>
              </Button>
            )}

            {(phase === "recording" || phase === "paused") && (
              <div className="active-actions">
                <Button
                  type="button"
                  size="lg"
                  className="main-action"
                  onClick={phase === "recording" ? handlePause : handleResume}
                >
                  {phase === "recording" ? <Pause size={19} aria-hidden="true" /> : <Play size={19} aria-hidden="true" />}
                  {phase === "recording" ? "Pause" : "Resume"}
                </Button>
              </div>
            )}

            {phase === "finishing" && (
              <Button type="button" size="lg" className="main-action" disabled>
                Saving clip…
              </Button>
            )}

            {phase === "complete" && (
              <div className="clip-actions">
                <div className="clip-ready-copy">
                  <span className="clip-ready-icon"><Check size={16} aria-hidden="true" /></span>
                  <div>
                    <p className="clip-ready-title">Workout clip ready</p>
                    <p className="clip-ready-subtitle">{formatElapsedTime(elapsedMilliseconds)} · timer + cues included</p>
                  </div>
                </div>
                {recordingUrl && (
                  <Button asChild type="button" size="lg" className="download-action">
                    <a href={recordingUrl} download={recordingName}>
                      <Download size={18} aria-hidden="true" />
                      Save to device
                    </a>
                  </Button>
                )}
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
            )}

            <p className="capture-footnote">
              <span className="footnote-mark" />
              Video, microphone, and cues stay on this device. Nothing is uploaded.
            </p>
          </section>
        </aside>
      </div>

      <footer className="app-footer">
        <span>emomcam <span className="footer-divider">/</span> TRAINING CAPTURE</span>
        <span>YOUR WORKOUT. YOUR CAMERA.</span>
      </footer>
    </main>
  );
}
