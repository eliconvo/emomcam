# EMOMCam

Record a workout with a timer built into the video. The timer stays inside the vertical 9:16 frame, so you can share a set without adding a stopwatch in a video editor.

## Record a ten-minute EMOM

1. Allow camera and microphone access. Position the phone vertically and check the preview.
2. Choose interval mode. Set the interval to **60 seconds** and the workout to **10 rounds** for an every-minute-on-the-minute session.
3. Test the beep and enable the countdown if you need time to get into position.
4. Start recording. When you finish, review the clip and select **Save to device**.

**Android camera limitation** — The 0.5× ultra-wide option may have no effect on some phones. Check the framing at 1× before starting a set.

## Run locally

Install Node.js and npm, then run these commands.

```sh
git clone https://github.com/eliconvo/emomcam.git
cd emomcam
npm ci
npm run dev
```

Open http://localhost:3000 on the development machine. For phone testing, use an HTTPS URL so the browser can request camera and microphone access.

## Build and test

- Run `npm test` for the Vitest suite and `npm run lint` for ESLint.
- Run `npm run build` followed by `npm run preview` to check the production web build.
- For Android, install Android Studio, run `npm run android:build` to build and sync the web assets with Capacitor, then run `npm run android:open`. Build the APK in Android Studio.

Before a long session, save a short test clip and play it back. Check the timer position, interval sound and microphone audio in the saved file.

## Deploy on Vercel

Import the repository using the **Vite** preset. Leave the root at the repository top level, build with `npm run build` and publish `dist`. Recording runs on the device and requires no Firebase project or separate backend.
