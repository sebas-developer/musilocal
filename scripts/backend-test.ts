// Checks the audio backend end to end: tags, cover art, playback, end-of-song.
// Needs ffmpeg (to make a test song). Linux/Windows also need mpv.
// MUSILOCAL_BACKEND=mpv forces mpv on macOS; MUSILOCAL_MPV_ARGS="--ao=null" for machines without audio.
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Helper, type HelperEvent } from "../src/helper"

const ffmpeg = Bun.which("ffmpeg")
if (!ffmpeg) throw new Error("ffmpeg is needed to make the test song")
const dir = await mkdtemp(join(tmpdir(), "musilocal-test-"))
const song = join(dir, "test.mp3"), cover = join(dir, "cover.png")
const run = async (args: string[]) => {
  const p = Bun.spawn([ffmpeg, "-v", "error", "-y", ...args], { stdout: "ignore", stderr: "inherit" })
  if ((await p.exited) !== 0) throw new Error("ffmpeg failed: " + args.join(" "))
}
await run(["-f", "lavfi", "-i", "testsrc2=s=128x128", "-frames:v", "1", cover])
await run(["-f", "lavfi", "-i", "sine=f=440:d=2", "-i", cover, "-map", "0:a", "-map", "1:v", "-c:a", "libmp3lame", "-b:a", "64k",
  "-c:v", "mjpeg", "-disposition:v", "attached_pic", "-id3v2_version", "3",
  "-metadata", "title=Test Tone", "-metadata", "artist=Musilocal CI", "-metadata", "album=Checks", song])

let failed = 0
const ok = (name: string, cond: boolean, extra = "") => {
  console.log(cond ? "PASS" : "FAIL", name, extra)
  if (!cond) failed++
}

const helper = new Helper()
const events: HelperEvent[] = []
helper.onEvent = (e) => events.push(e)
helper.start()
console.log("backend:", helper.kind)

const art = join(dir, "art.rgb")
const info = await helper.probe("t1", song, art)
ok("reads title", info.title === "Test Tone", String(info.title))
ok("reads artist", info.artist === "Musilocal CI", String(info.artist))
ok("reads duration", Math.abs((info.duration ?? 0) - 2) < 0.3, String(info.duration))
ok("extracts cover art", !!info.art && (await Bun.file(art).size) === 64 * 64 * 3)

helper.send({ cmd: "volume", v: 0 })
helper.send({ cmd: "load", path: song, title: "Test Tone", artist: "", album: "", play: true, at: 0 })
const until = async (pred: () => boolean, ms: number) => {
  const end = Date.now() + ms
  while (Date.now() < end && !pred()) await Bun.sleep(50)
  return pred()
}
ok("starts playing", await until(() => events.some((e) => e.ev === "state" && e.playing), 5000))
ok("reports the end of the song", await until(() => events.some((e) => e.ev === "ended"), 8000))

helper.stop()
await rm(dir, { recursive: true, force: true })
console.log(failed ? `${failed} failed` : "all backend checks passed")
process.exit(failed ? 1 : 0)
