#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p work/offline/evidence
pnpm -s build
node verification/offline/run.mjs
node verification/offline/races.mjs
