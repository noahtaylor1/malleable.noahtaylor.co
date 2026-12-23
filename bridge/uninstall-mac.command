#!/bin/bash
# Double-click to stop the bridge and take it out of your login items.
# Leaves the folder and config.json alone; delete those yourself if you
# want the access code gone too.
set -euo pipefail
LABEL="co.noahtaylor.malleable-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
printf '\n  Stopping the bridge...\n'
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || launchctl unload -w "$PLIST" 2>/dev/null || true
rm -f "$PLIST"
printf '  Stopped, and it will not start at login any more.\n\n'
printf '  config.json still holds your access code. To be rid of it:\n'
printf '    rm "%s/config.json"\n\n' "$(cd "$(dirname "$0")" && pwd)"
read -r -p '  Press return to close. ' _
