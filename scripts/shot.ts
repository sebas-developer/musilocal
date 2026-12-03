// Renders preview frames of the UI with OpenTUI's test renderer and serves them as canvas pages.
// Usage: MUSILOCAL_HOME=scratch/home bun scripts/shot.ts <samplesDir>   (view with scripts/preview.ts)
import { createTestRenderer } from "@opentui/core/testing"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { App } from "../src/app"
import { Helper } from "../src/helper"
import { Library, importInto } from "../src/library"
import { Player } from "../src/player"

const samples = process.argv[2]!
const lib = await Library.open()
if (!lib.playlists.length) {
  const real = new Helper()
  real.start()
  for (const d of (await readdir(samples)).sort()) {
    const p = lib.createPlaylist(d)
    await importInto(lib, real, p, [join(samples, d)], () => {})
  }
  const all = [...lib.tracks.values()]
  for (const i of [0, 2, 6, 10, 12]) if (all[i]) lib.toggleLike(all[i]!.id)
  await lib.saveNow()
  real.stop()
}

const fake = { send() {}, onEvent: () => {} } as unknown as Helper
const player = new Player(fake, lib)
const night = lib.playlists.find((p) => p.name === "Night Drive")!

function findText(frame: string, text: string) {
  const lines = frame.split("\n")
  for (let y = 0; y < lines.length; y++) {
    const i = lines[y]!.indexOf(text)
    if (i >= 0) return { x: [...lines[y]!.slice(0, i)].length, y }
  }
  throw new Error("not found: " + text)
}

type Scene = { name: string; w: number; h: number; setup: (app: App, s: Awaited<ReturnType<typeof createTestRenderer>>) => Promise<void> }
const scenes: Scene[] = [
  { name: "home", w: 160, h: 45, setup: async (app) => { app.panel = "now" } },
  {
    name: "playlist", w: 160, h: 45,
    setup: async (app, s) => {
      app.panel = "now"
      ;(app as any).go({ kind: "playlist", id: night.id })
      await s.renderOnce()
      await s.mockMouse.moveTo(70, 33)
    },
  },
  {
    name: "queue-menu", w: 160, h: 45,
    setup: async (app, s) => {
      app.panel = "queue"
      player.addToQueue([...lib.tracks.keys()][9]!)
      player.addToQueue([...lib.tracks.keys()][12]!)
      ;(app as any).go({ kind: "playlist", id: lib.playlists[2]!.id })
      await s.renderOnce()
      const at = findText(s.captureCharFrame(), "Grid Runner")
      await s.mockMouse.click(at.x + 4, at.y, 2 as any)
      await s.renderOnce()
      const item = findText(s.captureCharFrame(), "Add to playlist")
      await s.mockMouse.moveTo(item.x + 2, item.y)
    },
  },
  {
    name: "search", w: 160, h: 45,
    setup: async (app, s) => {
      app.panel = "none"
      app.query = "la"
      app.searchFocused = true
      ;(app as any).go({ kind: "search" })
      app.searchFocused = true
      await s.renderOnce()
      await s.mockMouse.moveTo(80, 7)
    },
  },
  {
    name: "accent", w: 160, h: 45,
    setup: async (app, s) => {
      const lofi = lib.playlists.find((p) => p.name === "Lo-Fi Mornings")!
      const cat = lofi.tracks.find((id) => lib.tracks.get(id)!.title === "Cat on the Radiator")!
      player.playList(lofi.tracks, lofi.tracks.indexOf(cat), "pl:" + lofi.id)
      player.playing = true
      player.t = 41
      app.panel = "now"
      ;(app as any).go({ kind: "playlist", id: lofi.id })
      await s.renderOnce()
      await Bun.sleep(30)
    },
  },
  {
    name: "full", w: 160, h: 45,
    setup: async (app, s) => {
      player.addToQueue([...lib.tracks.keys()][9]!)
      app.setFull(true)
      await s.renderOnce()
      await s.mockMouse.moveTo(80, 40)
    },
  },
  {
    name: "full2", w: 160, h: 45,
    setup: async (app, s) => {
      const lofi = lib.playlists.find((p) => p.name === "Lo-Fi Mornings")!
      const cat = lofi.tracks.find((id) => lib.tracks.get(id)!.title === "Cat on the Radiator")!
      player.playList(lofi.tracks, lofi.tracks.indexOf(cat), "pl:" + lofi.id)
      player.playing = true
      player.t = 41
      ;(app as any).bgAngle = 1.1
      app.setFull(true)
      await s.renderOnce()
      await Bun.sleep(30)
    },
  },
  { name: "compact", w: 110, h: 34, setup: async (app) => { app.panel = "none"; (app as any).go({ kind: "liked" }) } },
]

const frames: Record<string, unknown> = {}
for (const sc of scenes) {
  const s = await createTestRenderer({ width: sc.w, height: sc.h })
  // Something playing, 1:23 in
  player.userQueue = []
  player.shuffle = false
  player.repeat = "all"
  player.playList(night.tracks, 1, "pl:" + night.id)
  player.playing = true
  player.t = 83
  player.volume = 0.65
  const app = new App(s.renderer, lib, player, fake)
  s.renderer.root.add(app)
  await s.renderOnce()
  await sc.setup(app, s)
  await s.renderOnce()
  await Bun.sleep(30)
  await s.renderOnce()
  const f = s.captureSpans()
  frames[sc.name] = {
    cols: f.cols,
    rows: f.rows,
    lines: f.lines.map((l) => l.spans.map((sp) => [sp.text, sp.fg.toInts().slice(0, 3), sp.bg.toInts().slice(0, 3), sp.attributes, sp.width])),
  }
  s.renderer.destroy()
}
await Bun.write("scratch/frames.json", JSON.stringify(frames))
console.log("frames:", Object.keys(frames).join(", "))
process.exit(0)
