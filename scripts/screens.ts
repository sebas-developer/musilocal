// Renders showcase frames of the real library (read-only) for the README and the website.
// Usage: bun scripts/screens.ts [out.json]   (uses MUSILOCAL_HOME or ~/Music/Musilocal)
import { createTestRenderer } from "@opentui/core/testing"
import { App } from "../src/app"
import type { Helper } from "../src/helper"
import { Library, type Playlist } from "../src/library"
import { Player } from "../src/player"
import { C, accentFrom, loadRaw } from "../src/pixel"

const out = process.argv[2] ?? "scratch/frames.json"
const lib = await Library.open()
if (!lib.playlists.length) throw new Error("library is empty")
const fake = { send() {}, onEvent: () => {} } as unknown as Helper
const player = new Player(fake, lib)
const bySize = [...lib.playlists].sort((a, b) => b.tracks.length - a.tracks.length)

/** Index of the first song from `from` whose cover gives a colorful accent. */
async function vivid(p: Playlist, from: number) {
  for (let k = 0; k < p.tracks.length; k++) {
    const i = (from + k) % p.tracks.length
    const raw = await loadRaw(p.tracks[i]!, lib.artPath(p.tracks[i]!))
    if (raw && accentFrom(raw)) return i
  }
  return from
}

function play(p: Playlist, index: number, t: number) {
  player.shuffle = false
  player.repeat = "all"
  player.userQueue = []
  player.playList(p.tracks, index, "pl:" + p.id)
  player.playing = true
  player.t = t
  player.volume = 0.7
}

function findText(frame: string, text: string, maxX = 9999) {
  const lines = frame.split("\n")
  for (let y = 0; y < lines.length; y++) {
    const i = lines[y]!.indexOf(text)
    if (i >= 0 && [...lines[y]!.slice(0, i)].length < maxX) return { x: [...lines[y]!.slice(0, i)].length, y }
  }
  throw new Error("not found: " + text)
}

type Setup = (app: App, s: Awaited<ReturnType<typeof createTestRenderer>>) => Promise<void>
const W = Number(process.env.COLS ?? 160), H = Number(process.env.ROWS ?? 45)
const scenes: Record<string, Setup> = {
  playlist: async (app, s) => {
    const p = bySize[1] ?? bySize[0]!
    play(p, await vivid(p, 3), 71)
    app.panel = "now"
    ;(app as any).go({ kind: "playlist", id: p.id })
    await s.renderOnce()
    await s.mockMouse.moveTo(70, 18)
  },
  home: async (app) => {
    play(bySize[0]!, 12, 96)
    app.panel = "now"
  },
  full: async (app) => {
    const p = bySize[0]!
    play(p, 7, 128)
    ;(app as any).bgAngle = 0.9
    app.setFull(true)
  },
  search: async (app) => {
    const count = new Map<string, number>()
    for (const t of lib.tracks.values()) if (/^[\x20-\x7e]{3,}$/.test(t.artist)) count.set(t.artist, (count.get(t.artist) ?? 0) + 1)
    const artist = [...count].sort((a, b) => b[1] - a[1])[0]![0]
    const p = bySize[0]!
    play(p, await vivid(p, 20), 54)
    app.panel = "now"
    app.query = artist.split(" ")[0]!.toLowerCase()
    ;(app as any).go({ kind: "search" })
  },
  queue: async (app, s) => {
    const p = bySize[2] ?? bySize[0]!
    play(p, await vivid(p, 2), 40)
    player.addToQueue(bySize[0]!.tracks[3]!)
    player.addToQueue(bySize[0]!.tracks[9]!)
    app.panel = "queue"
    ;(app as any).go({ kind: "playlist", id: p.id })
    await s.renderOnce()
    const ascii = p.tracks.slice(6, 14).map((id) => lib.tracks.get(id)!).find((t) => /^[\x20-\x7e]{6,}/.test(t.title))!
    const at = findText(s.captureCharFrame(), ascii.title.slice(0, 6), 110)
    await s.mockMouse.click(at.x + 2, at.y, 2 as any)
    await s.renderOnce()
    const item = findText(s.captureCharFrame(), "Add to playlist")
    await s.mockMouse.moveTo(item.x + 2, item.y)
  },
}

const frames: Record<string, unknown> = {}
for (const [name, setup] of Object.entries(scenes)) {
  const s = await createTestRenderer({ width: W, height: H })
  const app = new App(s.renderer, lib, player, fake)
  ;(app as any).syncAnim = () => {} // still frames only
  s.renderer.root.add(app)
  await s.renderOnce()
  await setup(app, s)
  // Let cover art load, then settle.
  for (let i = 0; i < 4; i++) {
    await Bun.sleep(40)
    await s.renderOnce()
  }
  await s.renderer.idle()
  await s.renderOnce()
  const f = s.captureSpans()
  frames[name] = {
    accent: C.accent,
    cols: f.cols,
    rows: f.rows,
    lines: f.lines.map((l) => l.spans.map((sp) => [sp.text, sp.fg.toInts().slice(0, 3), sp.bg.toInts().slice(0, 3), sp.attributes, sp.width])),
  }
  app.setFull(false)
  s.renderer.destroy()
}
await Bun.write(out, JSON.stringify(frames))
console.log("frames:", Object.keys(frames).join(", "))
process.exit(0)
