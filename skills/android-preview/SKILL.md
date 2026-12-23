---
name: android-preview
description: Preview, screenshot and drive an Android app headlessly on this host - no emulator and no KVM - using apksim, and run instrumented Compose/Espresso tests. Use whenever a task needs to see or verify an Android UI ("check the Android client", "does the screen render", "take a screenshot of the APK", "run the androidTest suite", "tap through the app"), especially for the storefront client.
---

# Android preview

This host is Linux without `/dev/kvm`, so the classic emulator is slow
(minutes to boot) and unstable here. apksim runs the APK as a single process
instead: first frame in seconds, a few hundred MB, and a control channel for
taps, typing, screenshots and UI dumps.

## What is installed

- `apksim` wrapper at `~/.local/bin/apksim` - runs the upstream Linux image
  `ghcr.io/aglose/apksim:0.101.0` in rootless Podman with a shared cache
  volume (`apksim-cache`) and the current directory mounted at `/work`.
- Android SDK at `~/.local/android-sdk` (set `ANDROID_HOME` when a Gradle
  build needs it, e.g. `ANDROID_HOME=$HOME/.local/android-sdk ./gradlew :app:assembleDebug`).
- The helper script next to this skill:
  `~/.config/opencode/skills/android-preview/scripts/android-preview.sh`
  (plus `drive.py`, extracted from the apksim image).

## Build the APK first

```sh
cd <repo>/client && ANDROID_HOME=$HOME/.local/android-sdk ./gradlew :app:assembleDebug
```

The APK is under `app/build/outputs/apk/debug/`.

## Quick preview with the script

```sh
android-preview.sh app-debug.apk
# -> /tmp/opencode/android-preview/: first-frame.png, instance.log

android-preview.sh app-debug.apk \
  --drive 'permission allow' --drive 'wait 2500' \
  --drive 'shot /work/home.png' --drive 'nodes'
```

- Every `--drive` argument is one control command, run in order.
- `/work` is the output folder (`OUT`, default `/tmp/opencode/android-preview`),
  so `shot /work/x.png` and `ui tree /work/tree.json` land next to the APK.
- `--keep` leaves the instance running on `--port` (default 7400) for more
  commands; otherwise it is quit and removed at the end.

## Driving a session by hand

```sh
APKSIM_PODMAN_ARGS='--name sim -d -p 127.0.0.1:7400:7400' \
  apksim --control 7400 --control-bind 0.0.0.0 app-debug.apk
# wait until `podman logs sim` shows "first-frame", then:
python3 $HOME/.config/opencode/skills/android-preview/scripts/drive.py 7400 \
  'permission allow' 'wait 2000' 'nodes' 'shot /work/home.png' 'quit'
podman rm -f sim
```

Coordinates are device pixels (default screen 822x1782). `tap-text TEXT`
taps the **first** node with that text - when a title and a button share a
label, use `nodes` bounds and `tap X Y` on the button instead.

## Useful control commands

| Goal | Command |
|---|---|
| see the tree | `nodes` (one line) or `ui tree /work/t.json` (full JSON) |
| interact | `tap X Y`, `tap-text TEXT`, `type TEXT`, `swipe X1 Y1 X2 Y2`, `back` |
| wait | `wait MS` (local sleep in drive.py), `wait until text=Save visible=true timeout=5000` |
| permissions | `permission allow`, `permission deny`, `permission grant NAME` |
| capture | `shot /work/x.png`, `record start`, `record stop` |
| debug | `logcat on`, `gaps`, `stats`, `activity`, `display` |
| settings | `appearance dark`, `locale de-DE`, `fontscale 1.3`, `rotate right` |
| network | `network offline`, `network 3g`, `open https://deep.link` |
| end | `quit` |

If the model can read images, open the PNG with the read tool; otherwise
`nodes`/`ui tree` is the text form of the screen.

## Instrumented tests (the Android e2e suite)

```sh
cd <repo>/client
ANDROID_HOME=$HOME/.local/android-sdk ./gradlew :app:assembleDebug :app:assembleDebugAndroidTest
apksim --instrument app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk \
  app/build/outputs/apk/debug/<app>-debug.apk
```

For a whole suite with JUnit XML output, use the image's runner instead -
run it from the folder that holds both APKs, the wrapper mounts it at `/work`:

```sh
cd /tmp/opencode/out   # app-debug.apk and app-debug-androidTest.apk live here
APKSIM_PODMAN_ARGS='--entrypoint instrument.py' apksim \
  app-debug.apk app-debug-androidTest.apk --xml junit.xml
```

## When apksim is not enough

It runs Android 17 (API 37) only, has no Google Play Services, and runs one
process per app. For an app that needs those, fall back to the emulator
(best-effort on this host, no KVM): an existing script such as
`storefront/scripts/android-ui-preview.sh` boots an AVD, installs the APK and dumps a
screenshot + UI hierarchy - expect ~3 minutes to boot and occasional
OOM kills. Use a real device for release verification.

## Caveats

- Native libraries must match the host ABI (`x86_64` here).
- The cache volume keeps app data between runs - a "fresh" first start needs
  `--fresh` or `podman volume rm apksim-cache` (then `podman volume create apksim-cache`).
- Always `quit`/`podman rm -f` instances you started; `podman ps` lists leftovers.
