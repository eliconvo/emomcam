import {
  formatElapsedTime,
  getMillisecondsUntilNextBeep,
  getRoundNumber,
  getRoundRemainingMilliseconds,
  getWorkRestStatus,
  type TimerDisplayMode,
  type WorkoutMode,
} from "@/lib/workout-timer";

export type VideoOverlayPhase =
  "ready" | "countdown" | "recording" | "paused" | "finishing" | "complete";

export interface VideoDrawRect {
  drawX: number;
  drawY: number;
  drawnWidth: number;
  drawnHeight: number;
}

export interface RecordingOverlayState {
  phase: VideoOverlayPhase;
  elapsedMilliseconds: number;
  intervalSeconds: number;
  countdownRemaining: number;
  timerDisplayMode: TimerDisplayMode;
  beepsEnabled: boolean;
  workoutMode?: WorkoutMode;
  restSeconds?: number;
  targetRounds?: number | null;
  previewReady?: boolean;
  countdownEnabled?: boolean;
}

export interface RecordingOverlayPalette {
  overlayFill: string;
  foreground: string;
  accent: string;
}

/**
 * Computes a cover-fill rectangle for a 9:16 portrait canvas so every zoom
 * mode (0.5x, 1x, 3x) fills the portrait frame edge-to-edge without black bars.
 * Both 0.5x and 1x draw at crisp 1.0x sensor scale (never upscaling 1x),
 * while 3x applies optical hardware zoom first and only crops the remaining
 * zoom factor from the active (preferably 4K UHD) stream.
 */
export function computePortraitZoomDrawRect(
  canvasWidth: number,
  canvasHeight: number,
  videoWidth: number,
  videoHeight: number,
  desiredZoom: number,
  appliedHardwareZoom = 1,
): VideoDrawRect {
  const coverScale = Math.max(canvasWidth / videoWidth, canvasHeight / videoHeight);
  const safeHardwareZoom = appliedHardwareZoom > 0 ? appliedHardwareZoom : 1;
  const digitalScale = desiredZoom <= 1 ? 1 : Math.max(1, desiredZoom / safeHardwareZoom);

  const scale = coverScale * digitalScale;
  const drawnWidth = videoWidth * scale;
  const drawnHeight = videoHeight * scale;

  return {
    drawX: (canvasWidth - drawnWidth) / 2,
    drawY: (canvasHeight - drawnHeight) / 2,
    drawnWidth,
    drawnHeight,
  };
}

function drawRoundedBox(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radii: number | number[],
) {
  if (
    typeof context.roundRect === "function" &&
    typeof context.beginPath === "function" &&
    typeof context.fill === "function"
  ) {
    context.beginPath();
    context.roundRect(x, y, width, height, radii);
    context.fill();
    return true;
  }

  context.fillRect(x, y, width, height);
  return false;
}

function drawSmallEmomcamLogo(
  context: CanvasRenderingContext2D,
  rightEdgeX: number,
  topY: number,
  foreground: string,
  accent: string,
) {
  const markSize = 28;
  const gap = 10;
  const font = '900 24px "Roboto", "Avenir Next", system-ui, sans-serif';
  const wordEmom = "EMOM";
  const wordCam = "CAM";

  const canMeasure = typeof context.measureText === "function";
  context.font = font;
  const emomWidth = canMeasure ? context.measureText(wordEmom).width : 78;
  const camWidth = canMeasure ? context.measureText(wordCam).width : 58;
  const textWidth = emomWidth + camWidth;
  const startX = rightEdgeX - (markSize + gap + textWidth);

  context.save();
  context.shadowColor = "rgba(0, 0, 0, 0.72)";
  context.shadowBlur = 10;
  context.shadowOffsetY = 2;

  // Tilted lime camera-frame brand mark matching the setup header lockup
  const markCenterX = startX + markSize / 2;
  const markCenterY = topY + markSize / 2;
  context.save();
  context.translate(markCenterX, markCenterY);
  if (typeof context.rotate === "function") {
    context.rotate((-7 * Math.PI) / 180);
  }
  context.fillStyle = accent;
  drawRoundedBox(context, -markSize / 2, -markSize / 2, markSize, markSize, [7, 7, 7, 3]);

  if (typeof context.rotate === "function") {
    context.rotate((7 * Math.PI) / 180);
  }
  context.strokeStyle = "#141820";
  context.lineWidth = 2.5;
  if (typeof context.roundRect === "function" && typeof context.stroke === "function") {
    context.beginPath();
    context.roundRect(-6, -6, 12, 12, [3, 3, 3, 1.5]);
    context.stroke();
  }
  context.restore();

  context.font = font;
  context.textAlign = "left";
  context.textBaseline = "middle";
  const textCenterY = topY + markSize / 2 + 1;
  const textX = startX + markSize + gap;

  context.fillStyle = foreground;
  context.fillText(wordEmom, textX, textCenterY);

  context.fillStyle = accent;
  context.fillText(wordCam, textX + emomWidth, textCenterY);
  context.restore();
}

export function drawRecordingOverlay(
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  state: RecordingOverlayState,
  palette: RecordingOverlayPalette,
) {
  const ready = state.phase === "ready";
  if (ready && !state.previewReady) return;

  const sideMargin = 44;
  const topMargin = 44;
  const horizontalPadding = 30;
  const logoHeight = 28;
  const bottomMargin = 34;
  const logoTopY = height - bottomMargin - logoHeight;

  const isRoundsOverlay = state.timerDisplayMode === "rounds";
  const isWorkRest = state.workoutMode === "interval" && (state.restSeconds ?? 0) > 0;
  const workRest = isWorkRest
    ? getWorkRestStatus(state.elapsedMilliseconds, state.intervalSeconds, state.restSeconds ?? 0)
    : null;
  const overlayRound = workRest
    ? workRest.round
    : getRoundNumber(state.elapsedMilliseconds, state.intervalSeconds);
  const roundTag =
    state.targetRounds && state.targetRounds > 0
      ? `ROUND ${overlayRound}/${state.targetRounds}`
      : `ROUND ${overlayRound}`;
  const readyLabel = state.countdownEnabled
    ? isRoundsOverlay ? "READY · 10S · ROUND 1" : "READY · 10S COUNTDOWN"
    : isRoundsOverlay ? "READY · ROUND 1" : "READY";
  const overlayLabel = ready ? readyLabel :
    state.phase === "countdown"
      ? "STARTS IN"
      : state.phase === "paused"
        ? isRoundsOverlay || isWorkRest
          ? `${isWorkRest ? `${workRest?.phase.toUpperCase()} · ` : ""}${roundTag} · PAUSED`
          : "PAUSED"
        : isWorkRest
          ? `${workRest?.phase === "work" ? "WORK" : "REST"} · ${roundTag}`
          : isRoundsOverlay
            ? roundTag
            : "TOTAL TIME";

  const overlayClockMs = ready ? (isRoundsOverlay ? state.intervalSeconds * 1_000 : 0) :
    state.phase === "countdown"
      ? state.countdownRemaining * 1_000
      : workRest
        ? workRest.remainingMs
        : isRoundsOverlay
          ? getRoundRemainingMilliseconds(state.elapsedMilliseconds, state.intervalSeconds)
          : state.elapsedMilliseconds;
  const clockText = formatElapsedTime(overlayClockMs);

  const hasSecondaryLine =
    state.phase === "recording" && (isRoundsOverlay || isWorkRest || state.beepsEnabled);
  const secondaryText = hasSecondaryLine
    ? isRoundsOverlay || isWorkRest
      ? `TOTAL ${formatElapsedTime(state.elapsedMilliseconds)}`
      : `NEXT ${formatElapsedTime(
          getMillisecondsUntilNextBeep(state.elapsedMilliseconds, state.intervalSeconds),
        )}`
    : null;

  const labelFont = '700 24px "Roboto Mono", ui-monospace, monospace';
  const clockFont = '700 72px "Roboto Mono", ui-monospace, monospace';
  const canMeasure = typeof context.measureText === "function";

  let maxContentWidth = 360;
  if (canMeasure) {
    context.font = labelFont;
    const labelWidth = context.measureText(overlayLabel).width;
    const secondaryWidth = secondaryText ? context.measureText(secondaryText).width : 0;
    context.font = clockFont;
    const clockWidth = context.measureText(clockText).width;
    maxContentWidth = Math.max(labelWidth, secondaryWidth, clockWidth);
  }

  const cardWidth = Math.min(
    width - sideMargin * 2 - 64,
    Math.max(410, Math.ceil(maxContentWidth + horizontalPadding * 2)),
  );
  const cardHeight = secondaryText ? 184 : 144;
  const overlayLeft = sideMargin;
  const overlayTop = topMargin;

  context.save();
  context.fillStyle = palette.overlayFill;
  const drewRoundedCard = drawRoundedBox(
    context,
    overlayLeft,
    overlayTop,
    cardWidth,
    cardHeight,
    24,
  );
  if (drewRoundedCard && typeof context.stroke === "function") {
    context.strokeStyle = "rgba(255, 255, 255, 0.16)";
    context.lineWidth = 2;
    context.stroke();
  }

  context.textBaseline = "alphabetic";
  context.fillStyle = palette.accent;
  context.font = labelFont;
  context.textAlign = "left";
  context.fillText(overlayLabel, overlayLeft + horizontalPadding, overlayTop + 44);

  context.fillStyle = palette.foreground;
  context.font = clockFont;
  context.textAlign = "left";
  context.fillText(clockText, overlayLeft + horizontalPadding - 2, overlayTop + 118);

  if (secondaryText) {
    context.fillStyle = "rgba(244, 245, 240, 0.76)";
    context.font = labelFont;
    context.textAlign = "left";
    context.fillText(secondaryText, overlayLeft + horizontalPadding, overlayTop + 158);
  }
  context.restore();

  if (state.phase === "recording" || state.phase === "countdown") {
    context.save();
    context.fillStyle = palette.accent;
    context.beginPath();
    context.arc(width - 91, 77, 12, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }

  if (!ready) drawSmallEmomcamLogo(context, width - sideMargin, logoTopY, palette.foreground, palette.accent);
}
