<p align="center">
  <img src="docs/assets/full.png" alt="musilocal full-screen now playing view" width="100%">
</p>

<h1 align="center">musilocal</h1>

<p align="center">
  A mouse-driven, pixel-art music player for your terminal.<br>
  Your own files. Playlists, queue, search, and a full-screen now playing view.<br>
  <a href="https://sebas-developer.github.io/musilocal/"><b>website</b></a> ·
  <a href="https://github.com/sebas-developer/musilocal/releases"><b>releases</b></a>
</p>

---

## Install

**macOS · Linux**

```sh
curl -fsSL https://raw.githubusercontent.com/sebas-developer/musilocal/main/install.sh | sh
```

**Windows** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/sebas-developer/musilocal/main/install.ps1 | iex
```

Then run `musilocal`. Click **+ Import** and pick a folder of songs; it becomes a playlist.

| | Audio | Needs |
|---|---|---|
| **macOS** (Apple Silicon, Intel) | native helper (AVFoundation), media keys, Control Center | nothing; ffmpeg optional for .ogg/.opus |
| **Linux** (x64, arm64) | [mpv](https://mpv.io) | `mpv` and `ffmpeg`; the installer offers to install them |
| **Windows** (x64) | [mpv](https://mpv.io) | `mpv` and `ffmpeg`; the installer gets them with winget |

It looks best in a terminal that ships Nerd Font symbols: **Ghostty**, **kitty** or **WezTerm**. Elsewhere it falls back to plain Unicode icons (force either with `MUSILOCAL_ICONS=nerd` or `unicode`).

## Screens

<table>
  <tr>
    <td><img src="docs/assets/playlist.png" alt="Playlist view"></td>
    <td><img src="docs/assets/home.png" alt="Home view"></td>
  </tr>
  <tr>
    <td><img src="docs/assets/queue.png" alt="Queue and right-click menu"></td>
    <td><img src="docs/assets/full.png" alt="Full-screen now playing"></td>
  </tr>
</table>

## What it does

- **Everything with the mouse.** Click, double-click to play, right-click menus, drag songs onto playlists or the queue, drag to reorder, click or drag the seek and volume bars, scroll anywhere.
- **Pixel covers.** Album art is drawn with half-block pixels, from tiny row thumbnails to a big cover in the now playing panel.
- **The song sets the color.** The accent color comes from the playing song's cover.
- **Full screen** (`f`, or click the cover): a huge, blurred, slowly turning copy of the cover behind the big cover and controls, with the whole playlist flowing on the right.
- **Your files, kept together.** Imported songs are copied into `~/Music/Musilocal`; the originals stay where they were.
- **Light on battery.** It only redraws when something changes. Idle: about 0% CPU. Playing: a 1 Hz tick for the time display.

Keys, for when your hand is already there: `space` play/pause, `f` full screen, `/` search, `esc` back, `←` `→` seek.

## Build from source

Needs [Bun](https://bun.sh). On macOS also Xcode command line tools (`swiftc`).

```sh
bun install
mkdir -p bin && swiftc -O -o bin/musilocald native/musilocald.swift   # macOS audio helper
bun run start
```

- `bun run test`: UI click tests and an audio backend check
- `bun run samples`: make a demo library of generated songs (needs ffmpeg)
- `sh scripts/release.sh v0.1.0`: build all platform archives into `dist/release`

## How it works

- **UI:** [OpenTUI](https://opentui.com) in Bun. The whole screen is drawn by one custom renderable, with its own mouse hit-testing, menus, drag and drop and dialogs. Frames render only on demand.
- **Audio on macOS:** `native/musilocald.swift`, a tiny helper using AVAudioPlayer, MPNowPlayingInfoCenter and MPRemoteCommandCenter. It talks JSON lines over stdin/stdout.
- **Audio on Linux/Windows:** mpv over its JSON IPC socket, and ffprobe/ffmpeg for tags and cover art (`src/mpv.ts`). Same protocol as the Swift helper.

## Settings

| Variable | Default | |
|---|---|---|
| `MUSILOCAL_HOME` | `~/Music/Musilocal` | where the library lives |
| `MUSILOCAL_ICONS` | auto | `nerd` or `unicode` |
| `MUSILOCAL_BACKEND` | auto | `mpv` to use mpv on macOS too |

## License

[MIT](LICENSE). The screenshots show the author's own library; the album art in them belongs to its owners.
