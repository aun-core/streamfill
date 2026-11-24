# StreamFill

A small Windows app for watching streaming sites (YouTube, Prime Video, Crunchyroll, Netflix, Disney+)
with built-in zoom-to-fill tools and third-party tracker blocking.

It is a thin shell: Rust + Tauri around the Microsoft Edge WebView2 engine that is already on
Windows 10/11. There is no rendering engine of its own, no accounts, no telemetry, no sync.
(Working name only. Choose your own name before you share or sell it; see "Rename" below.)

## 1. Install once

- Rust (you already have `cargo`)
- Node.js (LTS)
- "Build Tools for Visual Studio" with the **Desktop development with C++** workload
- WebView2 Runtime (already on most Windows 10/11 PCs)

## 2. Run it

```
npm install
npm run dev
```

The first build compiles a lot and takes several minutes. Later runs are fast.

## 3. Make the installer

```
npm run build
```

The installer appears in `src-tauri/target/release/bundle/nsis/`.

## Using it

Pick a tile. While a video plays, move the mouse and a small bar appears at the top:
Home, Full screen, Zoom mode (click = next mode, scroll = fine zoom), Reset, Picture.

| Keys | Action |
|---|---|
| Alt+Z | Fill the screen (Off / Fill) |
| Alt+X | Crop to 16:9, 18:9, 21:9, 32:9, then off |
| Alt+[  Alt+] | Fine zoom out / in |
| Alt+arrows | Move the picture (when it is zoomed) |
| Alt+R | Reset zoom, pan and picture |
| Alt+H | Back to the start screen |
| F11 | Full screen |

Settings are remembered per site. The sites' own fullscreen buttons also work.

How the modes work: *Fill* zooms until the picture covers the player. *Crop* keeps only the middle band of
the picture at that aspect ratio, which removes black bars that are part of the video itself
(for example a 2.39:1 film inside a 16:9 frame: use 21:9). Only CSS transforms and filters are
used, so it works on DRM-protected video too.

## Tracker blocking

`src-tauri/src/blocklist.txt` lists third-party analytics and tracking hosts. They are blocked at the
network level using a WebView2 start-up option, so nothing is sent to them. Add or remove lines as you like
and rebuild.

Limits: a site's own first-party analytics (for example inside youtube.com) cannot be blocked this way
without breaking the site. Ad networks are deliberately not listed. If a site breaks, delete the most recent
lines you added to the blocklist. If the window opens blank, remove the `--host-resolver-rules=...`
part in `browser_args()` in `src-tauri/src/main.rs` and tell me.

## Keeping it light on RAM

One window, no tabs, no extensions, nothing running in the background. The player still uses the WebView2
processes, so one open video costs about what one Edge tab on that site costs.

## Change things

- **Add a site:** add its domain to `ALLOWED` in `src-tauri/src/main.rs` and a tile in `src/index.html`.
  Sites not on the list open in your normal browser.
- **Shortcuts:** edit `KEYS` at the top of `src-tauri/src/inject.js`.
- **Rename:** change `productName`, `identifier` (use your own, e.g. `com.yourname.appname`) in
  `src-tauri/tauri.conf.json`, the `.title(...)` in `main.rs`, the `<title>`/`<h1>` in `index.html`, and
  replace `src-tauri/icons/`.

## Not built yet

Elastic Stretch, sharpness/vibrance, profiles, automatic black-bar detection, ambient glow,
a settings screen for shortcuts, a per-site tracker toggle, license keys.
Automatic detection and ambient glow need to read video pixels, which DRM video does not allow
(Netflix, Prime, Crunchyroll), so they could only work on YouTube.

## Known limits

- The zoom is applied to the page's `<video>` element. If a site's player does not clip overflow, a zoomed
  picture may spill past the player. Tell me which site.
- Netflix may cap picture quality in a custom app. Test it.
- Google may block sign-in to YouTube inside an embedded window. YouTube plays without signing in.
- Using this with a streaming service is covered by that service's terms. Read them before you share
  or sell the app.

## Status

Compile-checked on Linux against Tauri 2.12 and the zoom logic was tested in a simulated page.
It has not been run on Windows yet, so expect to paste me an error or two.
