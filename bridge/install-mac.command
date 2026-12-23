#!/bin/bash
# ══════════════════════════════════════════════════════════════════
#  Double-click this file.
#
#  It asks for the printer's address and access code, then sets the
#  bridge up to start when you log in and to keep running on its own.
#  After this you never open a terminal again: the SEND button in CL1
#  just works, as long as you are on the printer's network.
#
#  To undo it all, double-click uninstall-mac.command.
# ══════════════════════════════════════════════════════════════════
set -euo pipefail
cd "$(dirname "$0")"
HERE="$(pwd)"
LABEL="co.noahtaylor.malleable-bridge"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/malleable-bridge.log"

printf '\n  Malleable bridge\n  ----------------\n\n'

# ── Node ──────────────────────────────────────────────────────────
if ! command -v node >/dev/null 2>&1; then
  printf '  Node is not installed, and the bridge is written in it.\n\n'
  printf '  The simplest fix, if you have no Homebrew: go to\n'
  printf '    https://nodejs.org\n'
  printf '  download the LTS installer for macOS, and double-click it.\n'
  printf '  It is an ordinary installer - keep clicking Continue.\n\n'
  printf '  With Homebrew:   brew install node\n\n'
  printf '  Then open a NEW Terminal window and double-click this\n'
  printf '  file again. A window already open will not see it.\n\n'
  read -r -p '  Press return to close. ' _; exit 1
fi
NODE="$(command -v node)"
MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$MAJOR" -lt 18 ]; then
  printf '  Node %s is too old; the bridge needs 18 or newer.\n' "$(node -v)"
  printf '  Update it from https://nodejs.org (the LTS installer),\n'
  printf '  or with Homebrew:   brew upgrade node\n\n'
  read -r -p '  Press return to close. ' _; exit 1
fi
printf '  Node %s at %s\n' "$(node -v)" "$NODE"

# ── its one dependency ────────────────────────────────────────────
if [ ! -d node_modules/basic-ftp ]; then
  printf '  Fetching the one library it needs...\n'
  npm install --silent
fi
printf '  Library present.\n\n'

# ── the printer ───────────────────────────────────────────────────
OLDHOST=""
if [ -f config.json ]; then
  OLDHOST="$(node -p 'try{require("./config.json").printer.host||""}catch(e){""}' 2>/dev/null || echo "")"
fi
if [ -n "$OLDHOST" ]; then
  printf '  Printer address [%s]: ' "$OLDHOST"; read -r HOST
  HOST="${HOST:-$OLDHOST}"
else
  printf '  The printer shows its address under Settings, Network.\n'
  printf '  Printer address (e.g. 192.168.1.15): '; read -r HOST
fi
[ -n "$HOST" ] || { printf '\n  No address given; nothing changed.\n\n'; read -r -p '  Press return to close. ' _; exit 1; }

printf '\n  The access code is on the same Settings screen, shown once\n'
printf '  LAN Only Mode is on. It is not echoed as you type it.\n'
printf '  Access code: '
read -r -s CODE
printf '\n'
[ -n "$CODE" ] || { printf '\n  No code given; nothing changed.\n\n'; read -r -p '  Press return to close. ' _; exit 1; }

# Written by node so the code is escaped properly whatever is in it,
# and readable only by you.
HOST="$HOST" CODE="$CODE" node -e '
  const fs = require("fs");
  fs.writeFileSync("config.json", JSON.stringify({
    port: 8787,
    printer: { name:"X1C", host:process.env.HOST, port:990, user:"bblp", code:process.env.CODE, dir:"/" },
    origins: ["https://malleable.noahtaylor.co","https://noahtaylor.co","http://127.0.0.1:8080","http://localhost:8080"]
  }, null, 2) + "\n", { mode: 0o600 });
'
unset CODE
chmod 600 config.json
printf '  Wrote config.json, readable only by you.\n\n'

# ── start it at login, and keep it up ─────────────────────────────
mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$HERE/malleable-bridge.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>$HERE</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLISTEOF

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null || launchctl load -w "$PLIST"
printf '  Installed as a login item.\n'

# ── did it actually come up ───────────────────────────────────────
printf '  Checking it answers'
OK=""
for _ in 1 2 3 4 5 6 7 8 9 10; do
  printf '.'
  if curl -fsS --max-time 2 -H 'Origin: https://malleable.noahtaylor.co' \
       http://127.0.0.1:8787/ping >/dev/null 2>&1; then OK=yes; break; fi
  sleep 1
done
printf '\n\n'

if [ -n "$OK" ]; then
  printf '  Running, and it will start again every time you log in.\n\n'
  printf '  Open CL1, switch the machine to X1C, and press SEND.\n'
  printf '  Files land on the card; start them from the printer.\n\n'
  printf '  It talks to the printer only when you press that button,\n'
  printf '  so nothing happens until you ask for it.\n\n'
else
  printf '  It did not answer. The log is at:\n    %s\n\n' "$LOG"
  printf '  Last few lines:\n'
  tail -n 12 "$LOG" 2>/dev/null | sed 's/^/    /' || printf '    (nothing logged yet)\n'
  printf '\n'
fi
read -r -p '  Press return to close. ' _
