import {
  formatElapsedTime,
  getMillisecondsUntilNextBeep,
  getRoundNumber,
  getRoundRemainingMilliseconds,
  type TimerDisplayMode,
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
}

export interface RecordingOverlayPalette {
  overlayFill: string;
  foreground: string;
  accent: string;
}

/**
 * Computes a cover-fill rectangle for a 9:16 portrait canvas so every zoom
 * mode (0.5x, 1x, 3x) fills the portrait frame without black letterboxing.
 * When optical ultra-wide hardware zoom (< 1x or ultra-wide lens) is active,
 * 0.5x and 1x both draw at 1.0x of their respective optical feeds; otherwise,
 * 0.5x uses the full 1.0x sensor frame while 1x crops to 1.6x so 0.5x visibly
 * zooms out in 9:16 portrait.
 */
export function computePortraitZoomDrawRect(
  canvasWidth: number,
  canvasHeight: number,
  videoWidth: number,
  videoHeight: number,
  desiredZoom: number,
  appliedHardwareZoom = 1,
  hasHardwareWideZoom = appliedHardwareZoom < 0.99,
): VideoDrawRect {
  const coverScale = Math.max(canvasWidth / videoWidth, canvasHeight / videoHeight);
  const safeHardwareZoom = appliedHardwareZoom > 0 ? appliedHardwareZoom : 1;

  let digitalScale: number;
  if (desiredZoom < 1) {
    digitalScale = 1;
  } else if (desiredZoom === 1) {
    digitalScale = hasHardwareWideZoom ? 1 : 1.6;
  } else {
    digitalScale = Math.max(1, desiredZoom / safeHardwareZoom);
  }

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
  if (state.phase === "ready") return;

  const sideMargin = 44;
  const cardWidth = width - sideMargin * 2;
  const cardHeight = 164;
  const logoHeight = 28;
  const logoTopGap = 14;
  const bottomMargin = 34;
  const logoTopY = height - bottomMargin - logoHeight;
  const overlayTop = logoTopY - logoTopGap - cardHeight;

  context.save();
  context.fillStyle = palette.overlayFill;
  const drewRoundedCard = drawRoundedBox(
    context,
    sideMargin,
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

  const isRoundsOverlay = state.timerDisplayMode === "rounds";
  const overlayRound = getRoundNumber(state.elapsedMilliseconds, state.intervalSeconds);
  const overlayLabel =
    state.phase === "countdown"
      ? "STARTS IN"
      : state.phase === "paused"
        ? isRoundsOverlay
          ? `ROUND ${overlayRound} · PAUSED`
          : "PAUSED"
        : isRoundsOverlay
          ? `ROUND ${overlayRound}`
          : "TOTAL TIME";

  const overlayClockMs =
    state.phase === "countdown"
      ? state.countdownRemaining * 1_000
      : isRoundsOverlay
        ? getRoundRemainingMilliseconds(state.elapsedMilliseconds, state.intervalSeconds)
        : state.elapsedMilliseconds;

  context.textBaseline = "alphabetic";
  context.fillStyle = palette.accent;
  context.font = '700 25px "Roboto Mono", ui-monospace, monospace';
  context.textAlign = "left";
  context.fillText(overlayLabel, sideMargin + 34, overlayTop + 46);

  if (state.phase === "recording" && (isRoundsOverlay || state.beepsEnabled)) {
    const secondaryText = isRoundsOverlay
      ? `TOTAL ${formatElapsedTime(state.elapsedMilliseconds)}`
      : `NEXT ${formatElapsedTime(
          getMillisecondsUntilNextBeep(state.elapsedMilliseconds, state.intervalSeconds),
        )}`;
    context.fillStyle = "rgba(244, 245, 240, 0.72)";
    context.font = '700 24px "Roboto Mono", ui-monospace, monospace';
    context.textAlign = "right";
    context.fillText(secondaryText, width - sideMargin - 34, overlayTop + 46);
  }

  context.fillStyle = palette.foreground;
  context.font = '700 84px "Roboto Mono", ui-monospace, monospace';
  context.textAlign = "left";
  context.fillText(formatElapsedTime(overlayClockMs), sideMargin + 32, overlayTop + 136);
  context.restore();

  if (state.phase === "recording" || state.phase === "countdown") {
    context.save();
    context.fillStyle = palette.accent;
    context.beginPath();
    context.arc(width - 91, 77, 12, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }

  drawSmallEmomcamLogo(context, width - sideMargin, logoTopY, palette.foreground, palette.accent);
}
