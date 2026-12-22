# Malleable

The tools, on their own site. Each one is a single page that draws a
toolpath and hands back the object.

| | |
|---|---|
| `/cl1/` | Coil pots — three standard vases pressing into one another |
| `/pl1/` | Planter — one obround wall at 7° off plumb |
| `/ct1/` | Coffee table — four tubes off the design file |
| `/s1/`  | Ribbon shelves — a path drawn on the wall, given depth |
| `/im1/` | Import — drop an FBX on the plate and slice it |
| `/plate/` | The drawing plate. Still served, not listed on the index. |

`/tools/` is the Python side: `sdf_gen.py`, `build.py`, and the specs and
rigs the CT1 page is generated from.

`/tools/send/` is the other end of the chain: a small relay that runs in
the shop and sends a finished G-code file to the Ginger over the
network, with the machine's progress and temperatures on the same page.
It is not served from this site — it runs beside the printer. See
[`tools/send/README.md`](tools/send/README.md).

The index page builds each preview from what the tool itself does — CT1's
two sections are tessellated out of `tools/specs/ct1.json`, CL1 runs its
own `vases` preset, PL1 opens on 420 × 200 × 160 at 7°.

## Going live

GitHub Pages, free, no account changes needed.

1. New **public** repo on GitHub, owned by `noahtaylor1` — `malleable.noahtaylor.co`.
2. Push this folder to it:
   ```
   git remote add origin git@github.com:noahtaylor1/malleable.noahtaylor.co.git
   git push -u origin main
   ```
3. Repo → **Settings → Pages** → Source: *Deploy from a branch*,
   branch `main`, folder `/ (root)`.
4. Same page, **Custom domain**: `malleable.noahtaylor.co`, Save, then
   tick **Enforce HTTPS** once it lets you.
5. DNS lives at **Cloudflare** (`rudy`/`wren.ns.cloudflare.com`), not
   Squarespace — add one record there:
   ```
   Type: CNAME    Name: malleable    Target: noahtaylor1.github.io
   Proxy status: DNS only (grey cloud)
   ```
   Grey cloud matters. Proxied, GitHub cannot complete its DNS check or
   issue the certificate. The apex records for `noahtaylor.co` are
   already DNS only, so this matches them.

`CNAME` in this repo already says `malleable.noahtaylor.co`, so step 4
mostly confirms what is already there. DNS takes ten minutes to a day.

Until that record resolves, the tools are still live at their old
addresses on `noahtaylor.co` — those folders have not been deleted.
Once the subdomain answers, they can come out of the main repo.

## Local

```
python3 -m http.server 8777
```
