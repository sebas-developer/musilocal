// Clicks through the UI with a mock mouse and checks what the player was told to do.
import { createTestRenderer } from "@opentui/core/testing"
import { App } from "../src/app"
import type { Helper } from "../src/helper"
import { Library } from "../src/library"
import { Player } from "../src/player"
import { ICON } from "../src/pixel"

const sent: any[] = []
const fake = { send: (c: any) => sent.push(c), onEvent: () => {} } as unknown as Helper
const lib = await Library.open()
const player = new Player(fake, lib)
const s = await createTestRenderer({ width: 160, height: 45 })
const app = new App(s.renderer, lib, player, fake)
s.renderer.root.add(app)
await s.renderOnce()
const frame = () => s.captureCharFrame()
const find = (text: string, maxX = 999) => {
  const lines = frame().split("\n")
  for (let y = 0; y < lines.length; y++) {
    const x = lines[y]!.indexOf(text)
    if (x >= 0 && [...lines[y]!.slice(0, x)].length < maxX) return { x: [...lines[y]!.slice(0, x)].length, y }
  }
  throw new Error("not on screen: " + text)
}
const ok = (name: string, cond: boolean) => {
  console.log(cond ? "PASS" : "FAIL", name)
  if (!cond) process.exitCode = 1
}
const click = async (t: string, dx = 0) => { const p = find(t); await s.mockMouse.click(p.x + dx, p.y); await s.renderOnce() }

await click("Night Drive")
ok("sidebar opens playlist", app.view.kind === "playlist")
const row = find("Rainy Overpass")
await s.mockMouse.click(row.x, row.y); await s.mockMouse.click(row.x, row.y); await s.renderOnce()
ok("double-click plays track", sent.some((c) => c.cmd === "load" && c.title === "Rainy Overpass"))
player.playing = true; player.dur = 243; player.t = 10; app.refresh(); await s.renderOnce()
const before = sent.length
const bar = find("0:10")
await s.mockMouse.click(bar.x + 30, bar.y); await s.renderOnce()
ok("click on progress bar seeks", sent.slice(before).some((c) => c.cmd === "seek" && c.t > 10))
await s.mockMouse.click(row.x, row.y, 2 as any); await s.renderOnce()
ok("right-click opens menu", frame().includes("Add to queue"))
await click("Add to queue")
ok("add to queue", player.userQueue.length === 1)
await click("Lo-Fi Mornings")
const lofiCount = lib.playlists.find((p) => p.name === "Lo-Fi Mornings")!.tracks.length
const r2 = find("Coffee Steam")
const target = find("Night Drive", 40)
await s.mockMouse.drag(r2.x, r2.y, target.x, target.y); await s.renderOnce()
ok("drag song onto playlist adds it", lib.playlists.find((p) => p.name === "Night Drive")!.tracks.length === 6)
await lib.removeFromPlaylist(lib.playlists.find((p) => p.name === "Night Drive")!, lib.playlists.find((p) => p.name === "Lo-Fi Mornings")!.tracks[0]!)
ok("lofi untouched", lib.playlists.find((p) => p.name === "Lo-Fi Mornings")!.tracks.length === lofiCount)
const search = find("What do you want")
await s.mockMouse.click(search.x, search.y); await s.renderOnce()
await s.mockInput.typeText("tunnel")
for (const ch of "tunnel") app.handleKey({ name: ch, sequence: ch, ctrl: false, meta: false, shift: false })
await s.renderOnce()
const mainArea = frame().split("\n").map((l) => [...l].slice(30, 115).join("")).join("\n")
ok("search filters", app.view.kind === "search" && mainArea.includes("Tunnel Lights") && !mainArea.includes("Coffee Steam"))
const sh = player.shuffle
s.renderer.root.getChildren()
await s.mockMouse.scroll(80, 20, "down"); await s.renderOnce()
ok("no crash on scroll", true)
console.log(sh === player.shuffle ? "" : "")
app.handleKey({ name: "escape", sequence: "\x1b", ctrl: false, meta: false, shift: false })
const fsIcon = ICON.fullscreen
await click(fsIcon)
ok("full-screen icon opens full screen", app.full && frame().includes("esc"))
app.handleKey({ name: "escape", sequence: "\x1b", ctrl: false, meta: false, shift: false })
await s.renderOnce()
ok("esc leaves full screen", !app.full)
app.setFull(true); await s.renderOnce()
await click("esc", -3)
ok("clicking the close icon leaves full screen", !app.full)
app.setFull(true); await s.renderOnce()
const nxt = find(ICON.next)
const beforeN = sent.length
await s.mockMouse.click(nxt.x, nxt.y); await s.renderOnce()
ok("next works in full screen", sent.slice(beforeN).some((c) => c.cmd === "load"))
s.renderer.destroy()
process.exit(process.exitCode ?? 0)
