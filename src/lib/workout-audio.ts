export type CueSound = "beep" | "airhorn" | "school-bell" | "buzzer" | "foghorn";

export const CUE_SOUNDS: { value: CueSound; label: string }[] = [
  { value: "beep", label: "Beep" },
  { value: "airhorn", label: "Airhorn" },
  { value: "school-bell", label: "School bell" },
  { value: "buzzer", label: "Buzzer" },
  { value: "foghorn", label: "Foghorn" },
];

// Disable AEC/AGC/NS so Android Chrome keeps AudioManager in normal media mode
// instead of MODE_IN_COMMUNICATION (which routes Web Audio & <video> to the earpiece
// and suppresses cue tones during playback).
export const AUDIO_CAPTURE_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};

export interface RecordingAudioMix {
  destination: MediaStreamAudioDestinationNode;
  cleanup: () => void;
}

export async function ensureRunningAudioContext(
  existingContext: AudioContext | null,
): Promise<AudioContext> {
  const AudioCtx =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (typeof AudioCtx !== "function") {
    throw new Error("Audio playback is not supported in this browser.");
  }

  let context = existingContext;
  if (!context || context.state === "closed") {
    try {
      context = new AudioCtx({ latencyHint: "interactive" });
    } catch {
      context = new AudioCtx();
    }
  }

  if (context.state !== "running") {
    await context.resume();
  }

  return context;
}

export function runWithResumedAudioContext(
  context: AudioContext | null,
  playFn: (activeContext: AudioContext) => void,
): boolean {
  if (!context || context.state === "closed") return false;

  if (context.state === "running") {
    playFn(context);
    return true;
  }

  void context
    .resume()
    .then(() => {
      if (context.state === "running") {
        playFn(context);
      }
    })
    .catch(() => {});

  return true;
}

export function scheduleCountdownBeep(
  context: AudioContext,
  cueVolume: number,
  recordingDestination?: MediaStreamAudioDestinationNode | null,
  delaySeconds = 0,
): void {
  const startedAt = context.currentTime + Math.max(0, delaySeconds);
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const peak = Math.max(0.001, cueVolume * 0.65);

  oscillator.type = "sine";
  oscillator.frequency.setValueAtTime(660, startedAt);
  gain.gain.setValueAtTime(0.001, startedAt);
  gain.gain.exponentialRampToValueAtTime(peak, startedAt + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.001, startedAt + 0.14);
  oscillator.connect(gain);
  gain.connect(context.destination);
  if (recordingDestination) {
    gain.connect(recordingDestination);
  }
  oscillator.start(startedAt);
  oscillator.stop(startedAt + 0.16);
  oscillator.onended = () => {
    oscillator.disconnect();
    gain.disconnect();
  };
}

export function scheduleCueTone(
  context: AudioContext,
  sound: CueSound,
  cueVolume: number,
  recordingDestination?: MediaStreamAudioDestinationNode | null,
  delaySeconds = 0,
): void {
  const safeDelay = Math.max(0, delaySeconds);
  const startedAt = context.currentTime + safeDelay;
  const volume = Math.max(0.001, cueVolume);

  const masterGain = context.createGain();
  masterGain.gain.setValueAtTime(volume, startedAt);

  let outputNode: AudioNode = masterGain;
  let compressor: DynamicsCompressorNode | null = null;
  if (typeof context.createDynamicsCompressor === "function") {
    compressor = context.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-10, startedAt);
    compressor.knee.setValueAtTime(10, startedAt);
    compressor.ratio.setValueAtTime(4, startedAt);
    compressor.attack.setValueAtTime(0.003, startedAt);
    compressor.release.setValueAtTime(0.15, startedAt);
    masterGain.connect(compressor);
    outputNode = compressor;
  }

  outputNode.connect(context.destination);
  if (recordingDestination) {
    outputNode.connect(recordingDestination);
  }

  let filterNode: BiquadFilterNode | null = null;
  const scheduleBusCleanup = (durationSeconds: number) => {
    window.setTimeout(
      () => {
        filterNode?.disconnect();
        compressor?.disconnect();
        masterGain.disconnect();
      },
      Math.ceil((safeDelay + durationSeconds + 0.15) * 1_000),
    );
  };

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

  if (sound === "beep") {
    const beepDuration = 0.5;
    scheduleVoice("sine", 987.77, 987.77, startedAt, beepDuration, 0.55, 0.012);
    scheduleVoice("triangle", 1_975.53, 1_975.53, startedAt, beepDuration, 0.22, 0.012);
    scheduleBusCleanup(beepDuration);
    return;
  }

  if (sound === "airhorn") {
    let hornBus: AudioNode = masterGain;
    if (typeof context.createBiquadFilter === "function") {
      filterNode = context.createBiquadFilter();
      filterNode.type = "lowpass";
      filterNode.frequency.setValueAtTime(2_900, startedAt);
      filterNode.Q.setValueAtTime(2.2, startedAt);
      filterNode.connect(masterGain);
      hornBus = filterNode;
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
    scheduleBusCleanup(0.5);
    return;
  }

  if (sound === "school-bell") {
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
    scheduleBusCleanup(bellDuration);
    return;
  }

  if (sound === "buzzer") {
    const buzzDuration = 0.5;
    let buzzBus: AudioNode = masterGain;
    if (typeof context.createBiquadFilter === "function") {
      filterNode = context.createBiquadFilter();
      filterNode.type = "lowpass";
      filterNode.frequency.setValueAtTime(1_250, startedAt);
      filterNode.Q.setValueAtTime(1.8, startedAt);
      filterNode.connect(masterGain);
      buzzBus = filterNode;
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
    scheduleBusCleanup(buzzDuration);
    return;
  }

  const hornDuration = 0.5;
  let fogBus: AudioNode = masterGain;
  if (typeof context.createBiquadFilter === "function") {
    filterNode = context.createBiquadFilter();
    filterNode.type = "lowpass";
    filterNode.frequency.setValueAtTime(680, startedAt);
    filterNode.Q.setValueAtTime(1.8, startedAt);
    filterNode.connect(masterGain);
    fogBus = filterNode;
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
  scheduleBusCleanup(hornDuration);
}

export function createRecordingAudioMix(
  audioContext: AudioContext,
  microphoneTracks: MediaStreamTrack[],
): RecordingAudioMix {
  const destination = audioContext.createMediaStreamDestination();

  // Keep a zero-amplitude audio carrier flowing into both the recorder destination
  // and the speakers so Chromium keeps the Web Audio clock active and MediaRecorder
  // receives valid audio frames immediately from t=0 even before any cue tone plays.
  let keepaliveNode: ConstantSourceNode | OscillatorNode | null = null;
  let keepaliveGain: GainNode | null = null;
  if (typeof audioContext.createConstantSource === "function") {
    const constant = audioContext.createConstantSource();
    constant.offset.setValueAtTime(0, audioContext.currentTime);
    constant.connect(destination);
    constant.connect(audioContext.destination);
    constant.start();
    keepaliveNode = constant;
  } else if (
    typeof audioContext.createOscillator === "function" &&
    typeof audioContext.createGain === "function"
  ) {
    const silentOsc = audioContext.createOscillator();
    const silentGain = audioContext.createGain();
    silentGain.gain.setValueAtTime(0, audioContext.currentTime);
    silentOsc.connect(silentGain);
    silentGain.connect(destination);
    silentGain.connect(audioContext.destination);
    silentOsc.start();
    keepaliveNode = silentOsc;
    keepaliveGain = silentGain;
  }

  let microphoneSource: MediaStreamAudioSourceNode | null = null;
  let microphonePullGain: GainNode | null = null;

  const liveMicTracks = microphoneTracks.filter((track) => track.readyState !== "ended");
  if (liveMicTracks.length > 0) {
    for (const track of liveMicTracks) {
      if ("enabled" in track) {
        track.enabled = true;
      }
    }
    const microphoneStream = new MediaStream(liveMicTracks);
    microphoneSource = audioContext.createMediaStreamSource(microphoneStream);
    microphoneSource.connect(destination);

    // Connect mic through a 0-gain sink to audioContext.destination so Chromium
    // continuously pulls live mic samples without creating speaker feedback.
    if (typeof audioContext.createGain === "function") {
      microphonePullGain = audioContext.createGain();
      microphonePullGain.gain.setValueAtTime(0, audioContext.currentTime);
      microphoneSource.connect(microphonePullGain);
      microphonePullGain.connect(audioContext.destination);
    }
  }

  const cleanup = () => {
    microphoneSource?.disconnect();
    microphoneSource = null;
    microphonePullGain?.disconnect();
    microphonePullGain = null;
    if (keepaliveNode) {
      try {
        keepaliveNode.stop();
      } catch {
        // Ignore already-stopped keepalive nodes.
      }
      keepaliveNode.disconnect();
      keepaliveNode = null;
    }
    keepaliveGain?.disconnect();
    keepaliveGain = null;
    destination.stream.getTracks().forEach((track) => track.stop());
  };

  return { destination, cleanup };
}
