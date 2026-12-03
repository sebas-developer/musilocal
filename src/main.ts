const VERSION = process.env.MUSILOCAL_VERSION ?? "dev"
const arg = process.argv[2]
if (arg === "--version" || arg === "-v") {
  console.log(`musilocal ${VERSION}`)
  process.exit(0)
}
if (arg === "--help" || arg === "-h") {
  console.log(`musilocal ${VERSION} - a pixel-art music player for the terminal

usage: musilocal

Everything is done with the mouse. Keys: space play/pause, f full screen, / search, esc back, ←/→ seek.
Library: ~/Music/Musilocal (set MUSILOCAL_HOME to change).
Icons: MUSILOCAL_ICONS=nerd|unicode.`)
  process.exit(0)
}

import { createCliRenderer } from "@opentui/core"
import { App } from "./app"
import { Helper } from "./helper"
import { Library } from "./library"
import { Player } from "./player"

const lib = await Library.open()
const saved = await lib.loadState()
const helper = new Helper()
helper.start()
const player = new Player(helper, lib)

const renderer = await createCliRenderer({
  exitOnCtrlC: false,
  useMouse: true,
  enableMouseMovement: true,
  backgroundColor: "#07070c",
})
renderer.setTerminalTitle("Musilocal")

const app = new App(renderer, lib, player, helper)
if (saved.panel) app.panel = saved.panel
renderer.root.add(app)

let lastTitle = ""
player.onChange = () => {
  const t = player.track
  const title = t ? `${player.playing ? "▶" : "‖"} ${t.title} · ${t.artist}` : "Musilocal"
  if (title !== lastTitle) renderer.setTerminalTitle((lastTitle = title))
  app.refresh()
}
player.restore(saved)

let lastLib = lib.version
setInterval(() => {
  // Library edits come from many places; redraw when it changed.
  if (lib.version !== lastLib) (lastLib = lib.version), app.refresh()
}, 250).unref()

renderer.keyInput.on("keypress", (k) => {
  if (k.ctrl && k.name === "c") return quit()
  app.handleKey(k)
})
renderer.keyInput.on("paste", (e) => app.pasteText(new TextDecoder().decode(e.bytes)))

let quitting = false
async function quit() {
  if (quitting) return
  quitting = true
  await lib.saveState({ ...player.saved(), panel: app.panel })
  await lib.saveNow()
  helper.stop()
  renderer.destroy()
  process.exit(0)
}
app.onQuit = quit
process.on("SIGTERM", quit)
process.on("SIGHUP", quit)
