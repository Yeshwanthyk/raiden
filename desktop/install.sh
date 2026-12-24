#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

destination="${1:-/Applications}/Raiden.app"
identifier=dev.raiden.desktop
if [[ -e "$destination" ]] && [[ "$(plutil -extract CFBundleIdentifier raw "$destination/Contents/Info.plist" 2>/dev/null || true)" != "$identifier" ]]; then
  echo "A different app already exists at $destination" >&2
  exit 1
fi
node -e 'if (Number(process.versions.node.split(".")[0]) < 24) throw Error("Select Node 24 or newer")'
command -v cloudflared >/dev/null || { echo "Install cloudflared first" >&2; exit 1; }
rustup run 1.99.1 cargo build --manifest-path desktop/Cargo.toml --locked --release
stage=$(mktemp -d "$(dirname "$destination")/.raiden.XXXXXX")
trap 'rm -rf "$stage"' EXIT
app="$stage/Raiden.app"
bin="$app/Contents/MacOS"
assets="$app/Contents/Resources"
icons="$stage/Raiden.iconset"
mkdir -p "$bin" "$assets" "$icons"
cp desktop/target/release/raiden-desktop "$bin/Raiden"
cp -L "$(command -v node)" "$bin/node"
cp -L "$(command -v cloudflared)" "$bin/cloudflared"
cp -R public/avatars "$assets/"
pnpm exec rolldown cli/desktop.ts --platform node -f esm -o "$assets/desktop.mjs"
for size in 16 32 128 256 512; do
  for scale in 1 2; do
    suffix=""
    if [[ $scale == 2 ]]; then suffix="@2x"; fi
    pixels=$((size * scale))
    sips -z "$pixels" "$pixels" ios/Raiden/Assets.xcassets/AppIcon.appiconset/Raiden.png \
      --out "$icons/icon_${size}x${size}${suffix}.png" >/dev/null
  done
done
iconutil -c icns "$icons" -o "$assets/Raiden.icns"
cat >"$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>$identifier</string>
<key>CFBundleName</key><string>Raiden</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleExecutable</key><string>Raiden</string>
<key>CFBundleIconFile</key><string>Raiden.icns</string>
<key>CFBundleVersion</key><string>2</string>
<key>CFBundleShortVersionString</key><string>$(awk -F'"' '/^version = /{print $2;exit}' desktop/Cargo.toml)</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
plutil -lint "$app/Contents/Info.plist"
for component in "$bin/node" "$bin/cloudflared" "$app"; do
  codesign --force --sign - "$component"
done
codesign --verify --deep --strict "$app"
if [[ -d "$destination" ]]; then mv "$destination" "$stage/previous.app"; fi
if ! mv "$app" "$destination"; then
  if [[ -d "$stage/previous.app" ]]; then mv "$stage/previous.app" "$destination"; fi
  exit 1
fi
echo "Installed $destination"
