// Linux/Windows audio backend: mpv (over its JSON IPC) for playback, ffprobe/ffmpeg for tags and cover art.
// It speaks the same command/event protocol as the macOS Swift helper.
import { connect, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { rm } from "node:fs/promises"
import { existsSync } from "node:fs"
import type { HelperEvent } from "./helper"

type Probe = Extract<HelperEvent, { ev: "probe" }>

const COVER_NAMES = ["cover", "folder", "front", "album", "albumart"]

/** Finds a tool on PATH, or (on Windows) in the places common installers put it. */
export function findTool(name: "mpv" | "ffmpeg" | "ffprobe"): string | null {
  const env = process.env[`MUSILOCAL_${name.toUpperCase()}`]
  if (env && existsSync(env)) return env
  const onPath = Bun.which(name)
  if (onPath || process.platform !== "win32") return onPath
  const exe = name + ".exe"
  const pf = process.env.ProgramFiles ?? "C:\\Program Files", local = process.env.LOCALAPPDATA ?? ""
  const home = process.env.USERPROFILE ?? "", choco = join(process.env.ProgramData ?? "C:\\ProgramData", "chocolatey")
  const pkg = name === "mpv" ? "mpv" : "ffmpeg", like = name === "mpv" ? "{mpv,MPV,Mpv}" : "{ffmpeg,FFmpeg,FFMPEG}"
  const dirs = [
    join(local, "Microsoft", "WinGet", "Links"), join(home, "scoop", "shims"), join(home, "scoop", "apps", pkg, "current"), join(choco, "bin"),
    ...(name === "mpv" ? [join(pf, "mpv"), join(pf, "MPV Player"), join(local, "Programs", "mpv")] : [join(pf, "ffmpeg", "bin"), "C:\\ffmpeg\\bin"]),
  ]
  for (const d of dirs) if (existsSync(join(d, exe))) return join(d, exe)
  // Package folders with versioned names: chocolatey lib\<pkg>\tools, winget Packages\<id>_<hash>\...
  const roots: [string, string][] = [[join(choco, "lib"), `*${like}*/tools/**/${exe}`], [join(local, "Microsoft", "WinGet", "Packages"), `*${like}*/**/${exe}`]]
  for (const [root, pattern] of roots) {
    if (!existsSync(root)) continue
    for (const f of new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true, followSymlinks: false })) return join(root, f)
  }
  return null
}

export class MpvBackend {
  onEvent: (e: HelperEvent) => void = () => {}
  private proc: ReturnType<typeof Bun.spawn> | null = null
  private sock: Socket | null = null
  private ipc = process.platform === "win32" ? `\\\\.\\pipe\\musilocal-${process.pid}` : join(tmpdir(), `musilocal-${process.pid}.sock`)
  private reqId = 0
  private pending = new Map<number, (data: unknown) => void>()
  private queue: string[] = []
  private playing = false
  private t = 0
  private dur = 0
  private pendingSeek = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private mpv = findTool("mpv")

  start() {
    if (!this.mpv) return
    this.proc = Bun.spawn(
      [this.mpv, "--idle=yes", "--no-video", "--no-terminal", "--really-quiet", "--audio-display=no", "--keep-open=no", `--input-ipc-server=${this.ipc}`,
        ...(process.env.MUSILOCAL_MPV_ARGS?.split(" ").filter(Boolean) ?? [])],
      { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
    )
    this.connect(0)
  }

  private connect(tries: number) {
    const s = connect(this.ipc)
    s.on("connect", () => {
      this.sock = s
      for (const line of this.queue) s.write(line)
      this.queue = []
      this.cmd(["observe_property", 1, "pause"])
      this.cmd(["observe_property", 2, "duration"])
      this.onEvent({ ev: "ready" })
    })
    s.on("error", () => {
      if (!this.sock && tries < 60) setTimeout(() => this.connect(tries + 1), 50)
    })
    let buf = ""
    s.on("data", (chunk) => {
      buf += chunk.toString()
      let i
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        if (line) this.handle(line)
      }
    })
  }

  private cmd(command: unknown[]): Promise<unknown> {
    const id = ++this.reqId
    const line = JSON.stringify({ command, request_id: id }) + "\n"
    return new Promise((res) => {
      this.pending.set(id, res)
      if (this.sock) this.sock.write(line)
      else this.queue.push(line)
    })
  }

  private handle(line: string) {
    let m: { event?: string; reason?: string; name?: string; data?: unknown; request_id?: number }
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    if (m.request_id) {
      this.pending.get(m.request_id)?.(m.data)
      this.pending.delete(m.request_id)
      return
    }
    switch (m.event) {
      case "file-loaded":
        if (this.pendingSeek > 0) this.cmd(["seek", this.pendingSeek, "absolute"])
        this.t = this.pendingSeek
        this.pendingSeek = 0
        this.publish()
        break
      case "end-file":
        if (m.reason === "eof") {
          this.stopTimer()
          this.playing = false
          this.onEvent({ ev: "ended" })
        } else if (m.reason === "error") this.onEvent({ ev: "error", message: "Can't play this file", path: "" })
        break
      case "property-change":
        if (m.name === "pause") {
          this.playing = m.data === false
          this.playing ? this.startTimer() : this.stopTimer()
          this.publish()
        } else if (m.name === "duration" && typeof m.data === "number") {
          this.dur = m.data
          this.publish()
        }
        break
    }
  }

  private publish() {
    this.onEvent({ ev: "state", playing: this.playing, t: this.t, dur: this.dur })
  }

  // One 1 Hz position poll, only while playing.
  private startTimer() {
    if (this.timer) return
    this.timer = setInterval(async () => {
      const t = await this.cmd(["get_property", "time-pos"])
      if (typeof t === "number") {
        this.t = t
        this.onEvent({ ev: "pos", t })
      }
    }, 1000)
  }

  private stopTimer() {
    clearInterval(this.timer)
    this.timer = undefined
  }

  send(c: Record<string, unknown>) {
    if (!this.mpv) {
      if (c.cmd === "load") this.onEvent({ ev: "error", message: "Install mpv to play audio", path: "" })
      return
    }
    const num = (k: string) => Number(c[k] ?? 0)
    switch (c.cmd) {
      case "load":
        this.pendingSeek = num("at")
        this.dur = 0
        this.cmd(["set_property", "pause", c.play === false])
        this.cmd(["loadfile", String(c.path), "replace"])
        break
      case "play":
        this.cmd(["set_property", "pause", false])
        break
      case "pause":
        this.cmd(["set_property", "pause", true])
        break
      case "toggle":
        this.cmd(["cycle", "pause"])
        break
      case "seek":
        this.t = num("t")
        this.cmd(["seek", this.t, "absolute"])
        this.publish()
        break
      case "volume":
        this.cmd(["set_property", "volume", Math.round(num("v") * 100)])
        break
      case "stop":
        this.cmd(["stop"])
        this.stopTimer()
        this.playing = false
        this.onEvent({ ev: "state", playing: false, t: 0, dur: 0 })
        break
    }
  }

  async probe(id: string, path: string, art: string, sourceDir?: string): Promise<Probe> {
    const out: Probe = { ev: "probe", id }
    const ffprobe = findTool("ffprobe"), ffmpeg = findTool("ffmpeg")
    if (!ffprobe) return out
    const proc = Bun.spawn([ffprobe, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", path], { stdout: "pipe", stderr: "ignore" })
    let info: { format?: { duration?: string; tags?: Record<string, string> }; streams?: { codec_type?: string; tags?: Record<string, string> }[] } = {}
    try {
      info = JSON.parse(await new Response(proc.stdout).text())
    } catch {}
    await proc.exited
    const tags: Record<string, string> = {}
    for (const src of [info.format?.tags, ...(info.streams ?? []).map((s) => s.tags)])
      for (const [k, v] of Object.entries(src ?? {})) tags[k.toLowerCase()] ??= v
    out.title = tags.title
    out.artist = tags.artist ?? tags.album_artist
    out.album = tags.album
    const d = parseFloat(info.format?.duration ?? "")
    if (d > 0) out.duration = d
    if (ffmpeg) {
      const embedded = (info.streams ?? []).some((s) => s.codec_type === "video")
      let src: string | null = embedded ? path : null
      if (!src) src = await findCover(sourceDir ?? dirname(path))
      if (src && (await writeArt(ffmpeg, src, art))) out.art = true
    }
    return out
  }

  stop() {
    this.stopTimer()
    this.cmd(["quit"])
    setTimeout(() => this.proc?.kill(), 200)
    if (process.platform !== "win32") rm(this.ipc, { force: true })
  }
}

async function findCover(dir: string) {
  try {
    const { readdir } = await import("node:fs/promises")
    for (const f of await readdir(dir)) {
      const m = f.toLowerCase().match(/^(.+)\.(jpe?g|png|webp)$/)
      if (m && COVER_NAMES.includes(m[1]!)) return join(dir, f)
    }
  } catch {}
  return null
}

/** Center-crops and scales a cover to 64x64 raw RGB with ffmpeg. */
async function writeArt(ffmpeg: string, src: string, out: string) {
  const p = Bun.spawn(
    [ffmpeg, "-v", "quiet", "-y", "-i", src, "-an", "-frames:v", "1", "-vf", "scale=64:64:force_original_aspect_ratio=increase,crop=64:64", "-f", "rawvideo", "-pix_fmt", "rgb24", out],
    { stdout: "ignore", stderr: "ignore" },
  )
  if ((await p.exited) !== 0) return false
  return (await Bun.file(out).size) === 64 * 64 * 3
}
