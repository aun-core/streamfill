# StreamFill

A lightweight Windows desktop app for watching streaming sites (YouTube, Prime Video, Crunchyroll, Netflix, JioHotstar) in one distraction-free window with built-in ultrawide video tools and third-party tracker blocking.

Built with Rust + Tauri 2 around the Microsoft Edge WebView2 engine already included in Windows 10/11—no custom rendering engine, no accounts, no telemetry, and no sync.

## Requirements (Building from Source)

- [Rust](https://rustup.rs/) (`cargo`)
- [Node.js](https://nodejs.org/) (LTS)
- Visual Studio Build Tools with the **Desktop development with C++** workload
- Microsoft Edge WebView2 Runtime (preinstalled on Windows 11 and most Windows 10 PCs)

## Run in Development

```bash
npm install
npm run dev
```

## Build Windows Installer

```bash
npm run build
```

The NSIS `.exe` installer is generated in `src-tauri/target/release/bundle/nsis/` (or your configured Cargo target directory).

## Features & Shortcuts

Pick a site on the start screen. While a video is playing, move the mouse to reveal the top control bar:
**Home**, **Full screen**, **Zoom**, **Elastic**, **Ambience**, **Crop**, **Reset**, and **Picture ▾**.

| Shortcut | Action |
|---|---|
| `Alt+Z` | Toggle **Zoom to Fill** (scroll wheel on button = fine zoom) |
| `Alt+E` | Toggle **Elastic Stretch** (scroll wheel on button = adjust edge width) |
| `Alt+A` | Toggle **Ambient Light** (windowed 4-side glow + fullscreen side-bar glow) |
| `Alt+X` | Cycle **Crop** aspect ratios (`16:9`, `18:9`, `21:9`, `32:9`, `4:3`, `Off`) |
| `Alt+[` / `Alt+]` | Fine zoom out / in |
| `Alt+Arrows` | Pan the picture while zoomed |
| `Alt+R` | Reset all zoom, pan, filters, and effects |
| `Alt+H` | Return to the home screen |
| `F11` | Toggle window full screen |

Settings are saved per site in `localStorage`.

### Picture ▾ Panel
- **Elastic Stretch:** Adjusts the outer edge stretch zone (`80px–500px`) while keeping the center `1:1` untouched.
- **Picture Filters:** Brightness, Contrast, and Saturation sliders.
- **Ambient Light Directions & Controls:** Toggle Top / Right / Bottom / Left glow directions, Glow intensity, Blur, Edge Size, Spread, Spread Fade Start/Curve, Resolution (`25%–100%`), Framerate Limit (`15–60 fps`), and Text Shadow.
- **Playback Speed & Audio Boost:** Quick speed presets (`0.5x–2x`) and Web Audio gain boost (`100%–300%`).

## DRM Compatibility

- **Works on all sites (including Widevine DRM — Netflix, Prime Video, Crunchyroll, JioHotstar):** Zoom to Fill, Crop, Pan, Picture Filters, Playback Speed, and Full screen (implemented via CSS `transform` and `filter`).
- **Non-DRM only (YouTube):** Elastic Stretch, Ambient Light, and Audio Boost read video/audio frames directly, which browser DRM blocks on protected streams. They automatically disable on DRM-protected videos.
- **JioHotstar notes:** Ambient Light is not available on JioHotstar. Also, if a stream has black bars baked into a 16:9 video frame, use **Crop** (`Alt+X`) or **Fine Zoom** (`Alt+]` / `Alt+[`) instead of **Zoom to Fill**.

## Tracker Blocking

`src-tauri/src/blocklist.txt` lists third-party analytics and tracking domains blocked at the DNS level via WebView2 `--host-resolver-rules`, so requests never leave your PC. Ad networks are deliberately not listed.

## Customization

- **Add a site:** Add its domain to `ALLOWED` in `src-tauri/src/main.rs` and add a tile in `src/index.html`. External links open in your default browser.
- **Change shortcuts:** Edit `KEYS` at the top of `src-tauri/src/inject.js`.
- **Branding:** Update `productName` and `identifier` in `src-tauri/tauri.conf.json`, `.title(...)` in `src-tauri/src/main.rs`, `src/index.html`, and `src-tauri/icons/`.

## Third-Party Acknowledgments

- Ambient Light rendering and YouTube layout integration are inspired by [youtube-ambilight](https://github.com/WesselKroos/youtube-ambilight) by Wessel Kroos (ISC/MIT License, Copyright (c) 2017 Wessel Kroos). No crash-reporting or telemetry code is included.

## Support & Follow

If you find StreamFill useful, star the repo or follow me on GitHub: [github.com/aun-core](https://github.com/aun-core).
