// Generates the demo songs (tones with tags + generated cover art) and imports them into a library.
// Used by the tests. Usage: MUSILOCAL_HOME=<dir> bun scripts/make-samples.ts [samplesDir]
import { mkdir, readdir } from "node:fs/promises"
import { join } from "node:path"
import { Helper } from "../src/helper"
import { Library, importInto } from "../src/library"
import { findTool } from "../src/mpv"

const out = process.argv[2] ?? "scratch/samples"
const ffmpeg = findTool("ffmpeg")
if (!ffmpeg) throw new Error("ffmpeg is needed")

const neon = "gradients=s=256x256:c0=0xff2a6d:c1=0x05d9e8:c2=0x01012b:n=3:type=radial:seed=4"
const wet = "mandelbrot=s=256x256:start_scale=1.5"
const orbit = "gradients=s=256x256:c0=0xffd23f:c1=0xee4266:c2=0x540d6e:n=3:type=linear:seed=9"
const sill = "gradients=s=256x256:c0=0x9bc53d:c1=0xe8d7a3:c2=0x5c4033:n=3:type=circular:seed=2"
const slow = "gradients=s=256x256:c0=0xf4a259:c1=0xbc4b51:c2=0x8cb369:n=3:type=spiral:seed=7"
const sunset = "gradients=s=256x256:c0=0xf72585:c1=0x7209b7:c2=0x4cc9f0:c3=0xffbe0b:n=4:type=linear:seed=1"
const vhs = "cellauto=s=256x256:rule=110"
// folder, title, artist, album, seconds, Hz, cover filter, ext
const songs: [string, string, string, string, number, number, string, string][] = [
  ["Night Drive", "Neon Highway", "Velvet Static", "City After Dark", 214, 220, neon, "mp3"],
  ["Night Drive", "Midnight Arcade", "Velvet Static", "City After Dark", 187, 247, neon, "mp3"],
  ["Night Drive", "Rainy Overpass", "Kasumi Lane", "Wet Asphalt", 243, 196, wet, "mp3"],
  ["Night Drive", "Tunnel Lights", "Kasumi Lane", "Wet Asphalt", 199, 262, wet, "mp3"],
  ["Night Drive", "Last Exit", "Orbit Youth", "Low Orbit", 265, 175, orbit, "m4a"],
  ["Lo-Fi Mornings", "Coffee Steam", "Paper Plants", "Windowsill", 152, 330, sill, "m4a"],
  ["Lo-Fi Mornings", "Sunday Crossword", "Paper Plants", "Windowsill", 171, 294, sill, "m4a"],
  ["Lo-Fi Mornings", "Cat on the Radiator", "Moss & Tea", "Slow Weekdays", 138, 349, slow, "mp3"],
  ["Lo-Fi Mornings", "Blue Mug", "Moss & Tea", "Slow Weekdays", 160, 392, slow, "mp3"],
  ["Lo-Fi Mornings", "Bus Window", "Hana Fields", "Commute", 145, 311, "testsrc2=s=256x256", "mp3"],
  ["Synthwave Mix", "Chrome Horizon", "Laser Tide", "Sunset Protocol", 232, 165, sunset, "m4a"],
  ["Synthwave Mix", "Grid Runner", "Laser Tide", "Sunset Protocol", 204, 185, sunset, "m4a"],
  ["Synthwave Mix", "Palm Static", "Delta Pulse", "VHS Summer", 221, 208, vhs, "mp3"],
  ["Synthwave Mix", "Arcade Heart", "Delta Pulse", "VHS Summer", 190, 233, vhs, "mp3"],
]

const run = async (args: string[]) => {
  const p = Bun.spawn([ffmpeg, "-loglevel", "error", "-y", ...args], { stdout: "ignore", stderr: "inherit" })
  if ((await p.exited) !== 0) throw new Error("ffmpeg failed")
}

await mkdir(join(out, "covers"), { recursive: true })
for (const [folder, title, artist, album, secs, hz, cover, ext] of songs) {
  const dir = join(out, folder)
  await mkdir(dir, { recursive: true })
  const file = join(dir, `${artist} - ${title}.${ext}`)
  if (await Bun.file(file).exists()) continue
  const img = join(out, "covers", album.replace(/\W+/g, "_") + ".png")
  if (!(await Bun.file(img).exists())) await run(["-f", "lavfi", "-i", cover, "-frames:v", "1", img])
  await run(["-f", "lavfi", "-i", `sine=f=${hz}:d=${secs}`, "-i", img, "-map", "0:a", "-map", "1:v",
    "-c:a", ext === "mp3" ? "libmp3lame" : "aac", "-b:a", "48k", "-ac", "1",
    "-c:v", ext === "mp3" ? "mjpeg" : "png", "-disposition:v", "attached_pic", "-id3v2_version", "3",
    "-metadata", `title=${title}`, "-metadata", `artist=${artist}`, "-metadata", `album=${album}`, file])
}

const lib = await Library.open()
if (!lib.playlists.length) {
  const helper = new Helper()
  helper.start()
  for (const d of (await readdir(out)).filter((d) => d !== "covers").sort()) {
    const p = lib.createPlaylist(d)
    const res = await importInto(lib, helper, p, [join(out, d)], () => {})
    console.log(`${d}: ${res.total - res.skipped}/${res.total} imported`)
  }
  const all = [...lib.tracks.values()]
  for (const i of [0, 2, 6, 10, 12]) if (all[i]) lib.toggleLike(all[i]!.id)
  await lib.saveNow()
  helper.stop()
}
console.log("library ready:", lib.tracks.size, "songs")
process.exit(0)
