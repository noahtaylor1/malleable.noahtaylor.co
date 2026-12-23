# Malleable bridge

A page cannot hand a file to a printer. The X1C speaks FTPS on port 990
and MQTT on 8883, and a browser has neither socket; it will not reach
`192.168.x.x` from an `https://` origin either. So CL1 talks to this
instead — a small service you run on the machine you are drawing on,
listening on the loopback address — and this talks to the printer over
your own network. You have to be on that network for any of it to work.

It does one thing: put a gcode file on the printer's card.

**It does not start the print.** That is deliberate, not unfinished. A
start command is the one instruction that moves a hot nozzle with nobody
necessarily standing there, and the printer's own screen is a better
place to confirm it than a web page two rooms away. The file arrives, you
walk over, you press print.

## Running it, on a Mac

Double-click **`install-mac.command`**. It asks for the printer's
address and access code, writes them to a file only you can read, and
sets the bridge to start when you log in and to come back if it ever
dies. After that there is no terminal: you are on the network, you press
SEND, the file goes. Double-click it again any time to change the
address or the code.

`uninstall-mac.command` stops it and takes it out of your login items.

It needs Node 18 or newer (`brew install node`); the installer says so
and stops if it is missing.

The bridge sits there doing nothing until the page asks it to send
something. It does not poll, it does not touch the printer on its own.

## Running it by hand, anywhere

```sh
cd bridge
npm install
cp config.example.json config.json     # then fill in the address and code
node malleable-bridge.mjs
```

Two things to put in `config.json`:

- **`printer.host`** — the printer's address on your network. On the X1C:
  Settings → the network page, or whatever your router calls it. Give it a
  static lease if you want this to keep working next month.
- **`printer.code`** — the LAN access code, on the same screen. This is
  the FTPS password.

`config.json` is gitignored. The code is read from there, or from
`MALLEABLE_PRINTER_CODE` if you would rather keep it in your shell. It is
never logged, never sent back to the page, and stripped out of error
messages before they go anywhere.

Then open CL1, switch the machine to X1C, and a **SEND TO X1C** button
appears beside GCODE. Press it and every pot on the plate goes over.

## What it will and will not answer

Anything on the internet can try to reach a port on your loopback once a
browser is pointed at it, so:

- it binds to `127.0.0.1` only, which keeps the rest of the network out;
- it answers only the pages named in `origins`, and 403s the rest;
- it will not take a path, only a filename — `../../etc/passwd` arrives
  as `passwd`;
- it caps a file at 64 MB;
- set `token` to a string and the page must send it as
  `X-Malleable-Token`. Only worth it if you share the machine.

## Why a browser is allowed to call it at all

`http://127.0.0.1` counts as a trustworthy origin, so an `https://` page
may call it without that being mixed content. Chrome then asks for one
extra round trip first — a preflight carrying
`Access-Control-Request-Private-Network` — and will not proceed unless
the answer allows it by name. The bridge answers that. Chrome and Firefox
are both happy; Safari has been stricter about reaching a local address
from a remote page, so if the button cannot find the bridge there, try
Chrome before assuming anything is broken.

If nothing answers, the button says so rather than failing quietly.

## What this was tested against

A stand-in printer: implicit FTPS on 9990 with a self-signed
certificate, the same handshake the X1C does. Four pots drawn in CL1 went
over the wire and landed on the card byte for byte, binary mode, no
mangled line endings. The origin rejection, the private-network
preflight, the path stripping and the size cap were each exercised.

The installer was run end to end with `launchctl` stubbed: it writes a
valid `config.json` readable only by its owner, generates a launchd
plist that parses, and calls `bootout` then `bootstrap` in that order.
The launchd part itself could only be tested on a Mac.

It has **not** been tested against a real X1C — there was no printer on
the network it was written on. The protocol is the ordinary one Bambu
Studio uses in LAN mode, but the first run is the real test. If it fails,
the console says what the printer said.

## The Ginger

Not wired up. If the G1 is on the network and running Moonraker, its
upload endpoint is a plain HTTP POST and would be a much shorter path
than this — a second target in `config.json` rather than a second bridge.
