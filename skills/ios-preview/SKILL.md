---
name: ios-preview
description: Preview, screenshot and test an iOS app - on a Mac with the iOS Simulator, or on a capable Linux host with vphone-linux (a virtual iPhone in QEMU). Use whenever a task asks to see or verify an iOS UI ("check the iOS client", "does it render on iOS", "take an iOS screenshot", "run the iOS simulator", "build the iOS framework"), including the storefront client's iOS target. Always check the host first - a plain Linux box cannot run iOS.
---

# iOS preview

There is no iOS runtime on a normal Linux host: Apple's simulator needs macOS
and Xcode, and Kotlin/Native iOS targets only build on a Mac. Decide by host
before doing anything else.

## Step 0: check the host

```sh
uname -s                       # Darwin = Mac, otherwise Linux
ls /dev/dri && vulkaninfo --summary   # a Vulkan GPU, needed by vphone-linux
df -h ~ && free -h             # vphone needs 100 GB disk and 16 GB RAM
sudo -n true                   # vphone's VM creation needs root
```

- **macOS** -> use the simulator path below.
- **Linux with a Vulkan GPU, >= 16 GB RAM, >= 100 GB free disk and sudo**
  -> the vphone-linux path below is possible (slow, ~1 h setup).
- **Anything else** (e.g. a small LXC container with no GPU) -> stop. Say
  plainly that iOS cannot run on this host and what is missing; do not clone,
  build or download anything. The shared KMP code is still covered by the
  desktop/common test suites.

## On a Mac: the iOS Simulator

```sh
cd client && ./gradlew :shared:linkDebugFrameworkIosSimulatorArm64
# embed MainViewController() from the shared framework in a small SwiftUI host app
xcrun simctl boot "iPhone 16"
open -a Simulator
xcrun simctl io booted screenshot /tmp/screen.png     # or recordVideo
```

Run the host app with `xcodebuild -scheme <scheme> -destination 'platform=iOS Simulator,name=iPhone 16' test`,
or open the project in Xcode. For an instrumented UI test, add an XCTest target
that drives the SwiftUI host.

## On a capable Linux host: vphone-linux

[vphone-linux](https://github.com/YahiaAngelo/vphone-linux) boots a virtual
iPhone (`vresearch101` platform) in QEMU under TCG, with reims-vgpu +
metal2vulkan drawing through the host's Vulkan GPU. No Mac needed. These
commands come from its docs, not from a run on this host:

```sh
git clone https://github.com/YahiaAngelo/vphone-linux.git && cd vphone-linux
./setup/setup.sh       # install deps, build QEMU/reims-vgpu/metal2vulkan (hours, ~15 GB)
./setup/create-vm.sh   # menu: device + iOS version; downloads ~13 GB of IPSWs,
                       # creates the VM (~45 GB) and boots it to the home screen
./vphone               # start it again later
```

- It is slow (arm64e under TCG): app launches take 4-20 s.
- Only an NVIDIA host GPU has been tested end to end; AMD needs `/dev/udmabuf`.
- Install your own IPA without an Apple ID: build with
  [xtool](https://github.com/xtool-org/xtool) on Linux, then
  `tools/install-ipa.py` (see the repo's docs/APP-DEVELOPMENT.md).
- Touch goes through the QEMU window or QMP (`tools/qmp.py`); the window's
  button bar has Home, Lock, Volume and Screenshot (`~/Pictures/vphone/`).
- Never boot two VMs from the same `Disk.img` - it corrupts the APFS image.

## Cross-platform fallback

The iOS UI is a thin wrapper (`MainViewController`) around the shared Compose
code, so logic and layout bugs usually show up in the desktop/common tests
first: `cd client && ./gradlew :shared:desktopTest :app:testDebugUnitTest`.
That is not an iOS runtime check - say so when reporting.
