#!/bin/sh
set -eu
mkdir -p work/agent-browser
cp eval/browser/agent-browser/package*.json work/agent-browser/
npm ci --ignore-scripts --prefix work/agent-browser --no-audit --no-fund
work/agent-browser/node_modules/.bin/agent-browser --version
