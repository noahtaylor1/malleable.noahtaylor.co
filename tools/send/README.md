# Malleable Send

A terminal for the shop printer. Drop a G-code file on a page, it goes
to the machine over the network, and the same page shows what the
machine is doing while it prints — progress, temperatures, position,
and a console that talks straight to Klipper.

It exists so a file can go to the Ginger without the built-in slicer
in the middle of it. The site's tools write the G-code; this sends it.

```
   browser  ──HTTP/SSE──>  relay  ──WS/HTTP──>  Moonraker  ──>  Klipper
   anywhere                 shop                  printer
```

The relay is one Node file with **no dependencies**. Nothing to
`npm install`, nothing to go stale, and it comes back on its own when
the printer is power-cycled.

---

## What it does

**Send.** Drop a `.gcode` file, or tap to pick one. *Upload* puts it on
the machine; *Upload & print* starts it as soon as it lands. The bar is
real upload progress, which matters when a 36-inch planter is 40 MB over
shop wifi. Files already on the machine are listed underneath and can be
started or deleted from there.

**Watch.** Percentage, layer, elapsed, remaining, nozzle height, paste
used and feedrate. Remaining is the print's own pace once it is a little
way in, and the slicer's estimate before that. Every heater and sensor
Klipper reports gets its own tile with a live trace and its target drawn
as a dashed line — the relay asks the machine what sensors it has rather
than assuming, so the paste zone shows up on its own.

**Drive.** Pause, resume, cancel. Set any heater. Home, read position,
turn the heaters off, motors off. A G-code line goes straight through,
with the machine's replies underneath and the up arrow for the last
thing you sent. Emergency stop is there, behind a confirmation.

Cancel, emergency stop, delete, and starting a print all ask first.

---

## What this touches on the printer's computer

**Nothing.** The relay runs on the shop computer, so the Ginger's Pi
gets no Node, no service and no config change. This section is here so
that stays true, and so the reasoning survives whoever reads it next:

**It does not touch the printer's configuration.** `printer.cfg` is not
read or written. Moonraker's config is not changed. Nothing is
installed into either. The relay is an ordinary network client of
Moonraker's API — the same API Mainsail and Fluidd already use, doing
the same things they do. From Klipper's side it is just another client.

**The safest way to try it is not to install anything.** Copy the
folder somewhere, run `node server.mjs` in a terminal, and press
Ctrl-C when you are done. That leaves no trace: no service, no boot
change, no file outside the folder you copied.

**It does not have to run on the printer's Pi at all.** Any machine on
the shop network that can reach Moonraker will do — a laptop, a spare
Pi, a NAS. Point `SEND_MOONRAKER` at `ginger.local:7125` instead of
`localhost`. If you would rather not put anything new on a working
printer, this is the answer; the only cost is that the relay is down
when that other machine is off.

Each further step is opt-in, and each is reversible:

| Step | What it writes | How to undo it |
|---|---|---|
| Copy the folder | one directory | delete it |
| `node server.mjs` | nothing | Ctrl-C |
| systemd unit | one file in `/etc/systemd/system/` | `systemctl disable --now malleable-send`, delete the file |
| `cloudflared` | a package and a service | uninstall the package |

**The one real system change is Node itself.** If the Pi has no Node 22,
installing it is a genuine change to the system — routine and
reversible, but it is apt touching a working printer host. Running the
relay on a different machine avoids it entirely. Check first with
`node --version`; the relay also checks on startup and refuses to run
with a clear message rather than failing halfway through a print.

**What is worth caring about is not bricking but motion.** Once this is
running, anyone with the operator token can heat the zone, move the
head and cancel a print, from anywhere the relay is reachable. That is
the point of it, and it is the part to be careful with — hence the
required token, the confirmations, and the read-only token for anyone
who only needs to watch. A wrong temperature target is a far more
realistic way to spoil a day than anything the install does.

---

## Setting it up on the shop computer

The relay lives on the always-on shop machine, not on the printer. The
Ginger's Pi is never touched: no Node on it, no service, no config
change. The relay reaches Moonraker across the network like any other
client.

It needs **Node 22 or newer**. Node 20 will not do — the relay uses
Node's built-in WebSocket client, which arrived in 22 — and it checks on
startup and says so rather than failing later. `node --version`.

### 1 · Give the printer a fixed address

Do this first; it is the step most likely to bite later. Either set a
static IP on the Ginger, or reserve its address in the shop router's
DHCP (by the printer's MAC). Then the relay can be pointed at something
that will not move.

`ginger.local` works only where mDNS does, which is unreliable across
machines and silently stops working when something on the network
changes. A fixed IP never does. Check what answers:

```sh
curl http://192.168.1.50:7125/printer/info
```

That should return JSON with Klipper's version. If it does, the relay
will work; if it does not, no amount of configuring this will help.

### 2 · Put the relay on the machine

```sh
sudo mkdir -p /opt/malleable-send
sudo cp -r server.mjs ui send.config.example.json /opt/malleable-send/
cd /opt/malleable-send
sudo cp send.config.example.json send.config.json
```

Edit `send.config.json`: set `moonraker` to the address from step 1, and
`token` to something long. Generate one with:

```sh
node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"
```

### 3 · Run it by hand once

```sh
node server.mjs
```

It prints the address to open. Check the page from another machine on
the shop network before making it permanent — temperatures should be
live and the terminal should answer `M105`. Ctrl-C when satisfied;
nothing has been installed yet.

### 4 · Make it start itself

**Linux** — `malleable-send.service`. Edit `User`, `WorkingDirectory`,
`SEND_TOKEN` and `SEND_MOONRAKER` in it, then:

```sh
sudo cp malleable-send.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now malleable-send
journalctl -u malleable-send -f
```

**macOS** — `com.malleable.send.plist`, as a LaunchDaemon so it runs at
boot with nobody logged in:

```sh
sudo cp com.malleable.send.plist /Library/LaunchDaemons/
sudo chown root:wheel /Library/LaunchDaemons/com.malleable.send.plist
sudo launchctl load -w /Library/LaunchDaemons/com.malleable.send.plist
```

**Windows** — easiest is [NSSM](https://nssm.cc): `nssm install
MalleableSend "C:\Program Files\nodejs\node.exe"
"C:\malleable-send\server.mjs"`, then set the environment variables on
the Environment tab and start the service. Task Scheduler with
*At startup* and *Run whether user is logged on or not* also works.

Either way it restarts on failure and comes up at boot. If the printer
is off, the relay says so on the page and connects by itself within
seconds of it coming up — no restart needed, and nothing to do in the
morning but open the page.

### Running it from somewhere else instead

Nothing ties it to the shop computer. Any machine that can reach
Moonraker will do — a laptop, a spare Pi — which is also the way to try
it without installing anything anywhere. The only cost is that the
relay is down whenever that machine is.

A token is required; the relay will not start without one, because the
page it serves can move a machine. It prints a fresh one if you have
none:

```sh
node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))"
```

Then open `http://<that-box>:7766` on the shop network and sign in.

### Every setting

Any of these can come from the environment instead of the config file,
which is what the service definitions do:

| | |
|---|---|
| `SEND_MOONRAKER` | `host:port` of Moonraker. Default `localhost:7125` |
| `SEND_MOONRAKER_KEY` | Moonraker API key, if yours is locked down |
| `SEND_TOKEN` | the operator token. **Required** |
| `SEND_VIEW_TOKEN` | optional second token that can watch but not touch |
| `SEND_PORT` | default `7766` |
| `SEND_MACHINE` | the name on the page. Default `Ginger G1` |
| `SEND_MAX_UPLOAD_MB` | default `512` |
| `SEND_VOLUMETRIC_E` | `true` reports paste in cm³; `false` reports filament in m |
| `SEND_TRUST_PROXY` | `true` behind a tunnel, so logs show the real caller |
| `SEND_TRUST_LAN` | `true` skips the token on the local network. Off by default |

---

## From anywhere in the world

The relay only listens on the shop network. To reach it from a phone on
the other side of the country, put a Cloudflare Tunnel in front of it.
The DNS for `noahtaylor.co` is already at Cloudflare, so this is the
short path, and **nothing is opened on the shop router** — the tunnel
dials out.

On the shop computer, beside the relay:

```sh
# install cloudflared (see Cloudflare's docs for your OS), then
cloudflared tunnel login
cloudflared tunnel create ginger
cloudflared tunnel route dns ginger print.noahtaylor.co
```

`~/.cloudflared/config.yml`:

```yaml
tunnel: ginger
credentials-file: /root/.cloudflared/<tunnel-id>.json
ingress:
  - hostname: print.noahtaylor.co
    service: http://localhost:7766
  - service: http_status:404
```

```sh
sudo cloudflared service install
```

Then uncomment `SEND_TRUST_PROXY=true` in the service definition and
restart the relay. The page is at `https://print.noahtaylor.co`, with a
real certificate, from anywhere — and because both the relay and the
tunnel sit on an always-on machine, it is there whether or not anyone
is in the shop.

Two machines now have to be up for a print to be startable remotely:
the shop computer and the printer. The shop computer being always-on is
what makes that reasonable; if it reboots, systemd (or launchd, or
NSSM) brings the relay back without anyone touching it.

Two things worth doing while you are in Cloudflare:

- **Cloudflare Access** in front of `print.noahtaylor.co`, with a rule
  for your own email and the operator's. That puts a second, separate
  login in front of the token, so a leaked token alone is not enough.
- Leave the tunnel hostname **proxied** (orange cloud). Unlike the
  `malleable` CNAME in the site's README, a tunnel needs the proxy —
  that is what the tunnel is.

Without Cloudflare, anything that forwards a port to `localhost:7766`
works the same way — Tailscale Funnel, a reverse proxy on a VPS. Do not
simply forward port 7766 on the shop router: that puts the machine on
the open internet behind one shared secret.

---

## Trying it without a machine

`fake-ginger.mjs` pretends to be Moonraker — the same socket, the same
objects, the same file routes. It heats on a lag, prints at a plausible
pace, answers `M105` and `M114`, and shuts Klipper down if you send it
`M112`. Two terminals:

```sh
node fake-ginger.mjs
SEND_MOONRAKER=localhost:7125 SEND_TOKEN=whatever-is-long-enough node server.mjs
```

The whole tool then works on a laptop with no machine in the room, which
is a better way for an operator to meet it than over a block of clay.
It is only a stand-in; it is never used in the shop.

---

## Notes

**Who can do what.** The operator token can do everything. The view
token, if you set one, can watch every number on the page but every
control is disabled and the server refuses the request as well, not just
the button. Useful for a tablet on the shop wall, or for watching a long
print from a phone you would rather not be able to cancel with.

Sessions are a signed cookie, good for 30 days, held in no database.
Changing the operator token signs everyone out.

**It does not read your G-code.** The relay moves bytes and reports
status. Bed size, speeds, temperatures and extrusion all come from
whatever wrote the file — `/im1/` and the other plates on the site, or
anything else. The only machine-specific assumption here is
`volumetric_e`, which decides whether used material reads as cm³ of
paste or metres of filament.

**What it needs from the printer.** Moonraker, reachable on the network.
Nothing has to be installed on the printer itself and no Klipper config
is changed. Layer counts appear if the file sets them
(`SET_PRINT_STATS_INFO`) or if the slicer wrote them into the metadata;
everything else works regardless.
