#!/usr/bin/env bash
# Install from a dedicated checkout, as the user running Docker Desktop.
set -euo pipefail
cd "$(dirname "$0")/../.."
label=com.corral.runner-update
domain="gui/$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
python3 - "$plist" <<'PY'
import os
import plistlib
import sys

with open('scripts/deploy/corral-runner-update.plist', 'rb') as template:
    job = plistlib.load(template)
job['ProgramArguments'][1] = job['ProgramArguments'][1].replace('CHECKOUT', os.getcwd())
for key in ('StandardOutPath', 'StandardErrorPath'):
    job[key] = job[key].replace('HOME', os.environ['HOME'])
job['EnvironmentVariables']['PATH'] = job['EnvironmentVariables']['PATH'].replace('HOME', os.environ['HOME'])
with open(sys.argv[1], 'wb') as output:
    plistlib.dump(job, output)
PY
launchctl bootout "$domain/$label" 2>/dev/null || true
launchctl bootstrap "$domain" "$plist"
echo "Runner updater installed. Log: $HOME/Library/Logs/corral-runner-update.log"
