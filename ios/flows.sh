#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# == 0 ]]; then
  echo "Start pnpm demo, then run pnpm ios:flows <simulator UDID> [...]" >&2
  exit 1
fi
export TEST_RUNNER_RAIDEN_TEST_FLOWS=1
export TEST_RUNNER_RAIDEN_TEST_SERVER=http://127.0.0.1:5196
if ! curl -fsS --max-time 5 "$TEST_RUNNER_RAIDEN_TEST_SERVER/api/sessions" | grep -q '"title":"Beacon"'; then
  echo "Start pnpm demo and wait for Ready before running the flows." >&2
  exit 1
fi
mkdir -p work/ios
for device in "$@"; do
  if [[ ! "$device" =~ ^[0-9a-fA-F-]{36}$ ]]; then
    echo "Expected a simulator UDID" >&2
    exit 1
  fi
  log="work/ios/flows-$device.log"
  echo "Testing $device. Full log in $log"
  if ! xcodebuild -project ios/Raiden.xcodeproj -scheme Raiden -configuration Debug \
    -destination "platform=iOS Simulator,id=$device" -derivedDataPath work/ios/flows \
    -parallel-testing-enabled NO CODE_SIGNING_ALLOWED=NO test > "$log" 2>&1 ||
    ! grep 'Raiden chat switches' "$log"; then
    tail -30 "$log" >&2
    exit 1
  fi
done
