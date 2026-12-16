#!/bin/sh
# Use the same team and bundle ID for each renewal to keep the app's local data.
set -eu

if [ "$#" -ne 3 ]; then
  echo "Usage: ios/install.sh DEVICE_UDID TEAM_ID BUNDLE_ID" >&2
  echo "Run xcrun devicectl list devices to find the connected iPhone or iPad." >&2
  exit 2
fi

device=$1
team=$2
bundle=$3
cd "$(dirname "$0")"
build="$PWD/build/device"
app="$build/Build/Products/Release-iphoneos/Raiden.app"

# Resolve a physical device before asking Xcode to update the team's provisioning.
if ! xcrun devicectl device info details --device "$device" --quiet --timeout 15; then
  echo "Connect and unlock the device, trust this Mac and check its UDID." >&2
  exit 1
fi
xcodebuild -quiet -project Raiden.xcodeproj -scheme Raiden -configuration Release \
  -destination "platform=iOS,id=$device" -derivedDataPath "$build" \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration \
  CODE_SIGN_STYLE=Automatic DEVELOPMENT_TEAM="$team" PRODUCT_BUNDLE_IDENTIFIER="$bundle" build

codesign --verify --strict --deep "$app"
xcrun devicectl device install app --device "$device" "$app"
xcrun devicectl device info apps --device "$device" --bundle-id "$bundle"
printf "Signing profile expires at "
security cms -D -i "$app/embedded.mobileprovision" | plutil -extract ExpirationDate raw -o - -
