import { Capacitor, registerPlugin } from "@capacitor/core";

interface WideCamera {
  start(): Promise<void>;
  frame(): Promise<{ jpeg: string }>;
  stop(): Promise<void>;
}

const camera = registerPlugin<WideCamera>("WideCamera");
export const NATIVE_WIDE = "android:wide";

export function canUseNativeWide() {
  return Capacitor.getPlatform() === "android" && Capacitor.isPluginAvailable("WideCamera");
}

async function timed<T>(request: Promise<T>, ms: number) {
  let timer: number | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error("Camera timed out")), ms);
      }),
    ]);
  } finally {
    window.clearTimeout(timer);
  }
}

// Request only the next frame after decoding the previous one, so slow devices
// never accumulate a queue of camera frames across the Capacitor bridge.
export class AndroidWideFeed {
  image: HTMLImageElement | null = null;
  private stopped = false;

  async start(onFailure: () => void) {
    await timed(camera.start(), 5000);
    await this.next();
    if (this.stopped) throw new Error("Camera closed");
    void this.pump(onFailure);
  }

  private async next() {
    const { jpeg } = await timed(camera.frame(), 4000);
    if (this.stopped) return;
    const frame = new Image();
    frame.src = "data:image/jpeg;base64," + jpeg;
    await frame.decode();
    if (!this.stopped) this.image = frame;
  }

  private async pump(onFailure: () => void) {
    while (!this.stopped) {
      try {
        await this.next();
      } catch {
        if (this.stopped) return;
        if (document.hidden) {
          await new Promise(resolve => window.setTimeout(resolve, 500));
          continue;
        }
        await this.stop();
        onFailure();
        return;
      }
    }
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.image = null;
    await camera.stop().catch(() => {});
  }
}
