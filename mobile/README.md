# Raiden Mobile (iOS)

Native iPhone app for Raiden built with NitroUI (`0.2.1`) and Xcode 27.2. Connects directly to your Cloudflare Access-protected Raiden deployment with no dev server required in Release builds.

Run `pnpm install --frozen-lockfile` from the repository root before installing mobile dependencies. The app uses the root Pi and Chord packages so transcript types stay in sync with the Worker.

## Prerequisites

- Apple Silicon Mac with Xcode 27.2+ and `bun` installed
- An iPhone running iOS 16+ (connected via USB or wireless Xcode pairing)
- An Apple Developer account (free Personal Team works for 7-day sideloads; paid Apple Developer Program for 1-year signing)

## Install on Your iPhone (Release, No Dev Server)

1. Install dependencies and prepare native Swift packages:
   ```sh
   cd mobile
   bun install
   ```
2. Open the Xcode project:
   ```sh
   open ios/NitroUI.xcodeproj
   ```
3. In Xcode:
   - Select the **NitroUI** target → **Signing & Capabilities**.
   - Enable **Automatically manage signing** and pick your **Team**.
   - If `dev.raiden.mobile` is taken in your Apple team, change **Bundle Identifier** to a unique reverse-DNS ID (for example `dev.<your-handle>.raiden`).
   - Edit Scheme (**Product → Scheme → Edit Scheme… → Run → Info**) and set **Build Configuration** to **Release** (this compiles the app with Static Hermes so it runs completely standalone without `bun run start`).
   - Select your connected iPhone in the device picker and press **Run** (`⌘R`).
4. On your iPhone (first install with a Personal Team):
   - Open **Settings → General → VPN & Device Management**, trust your developer certificate, then launch **Raiden**.

## Sign In

1. Enter your HTTPS Raiden URL (e.g. `https://raiden-dev.yeshyendamuri.dev` or `https://raiden-eval.yeshyendamuri.dev`).
2. Tap **Sign in with Cloudflare Access** to complete your normal Access login in the native modal sheet.
   - Alternatively, expand **Use Access token instead** and paste the JWT from `cloudflared access token -app=<url>`.
3. Credentials are stored in the iOS Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) scoped to that exact HTTPS host, and cleared on **Sign out** or session expiration.

## CLI Builds

- Simulator Release build (ad-hoc signed with Keychain entitlements for cold-relaunch persistence):
  ```sh
  cd mobile && bun run ios:release:sim
  ```
- Physical iPhone arm64 Release build (unsigned check):
  ```sh
  xcodebuild -project mobile/ios/NitroUI.xcodeproj -scheme NitroUI -configuration Release -destination "generic/platform=iOS" -derivedDataPath mobile/.nitro/build-ios CODE_SIGNING_ALLOWED=NO build
  ```
- Typecheck:
  ```sh
  cd mobile && bun run typecheck
  ```
