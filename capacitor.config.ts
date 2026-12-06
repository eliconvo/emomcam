import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.emomcam.app",
  appName: "emomcam",
  webDir: "dist-android",
  backgroundColor: "#141820",
  android: {
    allowMixedContent: false,
    captureInput: true,
  },
};

export default config;
