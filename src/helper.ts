import { join, dirname } from "node:path"
import { existsSync } from "node:fs"
import { MpvBackend } from "./mpv"

export type HelperEvent =
  | { ev: "ready" }
  | { ev: "state"; playing: boolean; t: number; dur: number }
  | { ev: "pos"; t: number }
  | { ev: "ended" }
  | { ev: "remote"; action: "next" | "prev" }
  | { ev: "error"; message: string; path: string }
  | { ev: "probe"; id: string; title?: string; artist?: string; album?: string; duration?: number; art?: boolean }

type Probe = Extract<HelperEvent, { ev: "probe" }>

function nativeHelperPath() {
  if (process.platform !== "darwin" || process.env.MUSILOCAL_BACKEND === "mpv") return null
  const candidates = [
    process.env.MUSILOCAL_HELPER,
    join(dirname(process.execPath), "musilocald"),
    join(import.meta.dir, "..", "bin", "musilocald"),
  ]
  for (const c of candidates) if (c && existsSync(c)) return c
  return null
}

/**
 * Plays audio and reads tags. On macOS this is the native Swift helper (AVFoundation, media keys,
 * Control Center). Elsewhere, or if the helper is missing, it falls back to mpv + ffmpeg.
 */
export class Helper {
  private proc: ReturnType<typeof Bun.spawn> | null = null
  private mpv: MpvBackend | null = null
  private probes = new Map<string, (p: Probe) => void>()
  private handler: (e: HelperEvent) => void = () => {}

  get onEvent() {
    return this.handler
  }
  set onEvent(fn: (e: HelperEvent) => void) {
    this.handler = fn
    if (this.mpv) this.mpv.onEvent = fn
  }

  /** Which backend is in use, for messages. */
  get kind(): "native" | "mpv" {
    return this.mpv ? "mpv" : "native"
  }

  start() {
    const native = nativeHelperPath()
    if (!native) {
      this.mpv = new MpvBackend()
      this.mpv.onEvent = this.handler
      this.mpv.start()
      return
    }
    const proc = Bun.spawn([native], { stdin: "pipe", stdout: "pipe", stderr: "ignore" })
    this.proc = proc
    this.read(proc.stdout as ReadableStream<Uint8Array>)
  }

  private async read(stream: ReadableStream<Uint8Array>) {
    const dec = new TextDecoder()
    let buf = ""
    for await (const chunk of stream) {
      buf += dec.decode(chunk, { stream: true })
      let i
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        if (!line) continue
        let e: HelperEvent
        try {
          e = JSON.parse(line)
        } catch {
          continue
        }
        if (e.ev === "probe") {
          this.probes.get(e.id)?.(e)
          this.probes.delete(e.id)
        } else this.handler(e)
      }
    }
  }

  send(cmd: Record<string, unknown>) {
    if (this.mpv) return this.mpv.send(cmd)
    const stdin = this.proc?.stdin as import("bun").FileSink | undefined
    stdin?.write(JSON.stringify(cmd) + "\n")
    stdin?.flush()
  }

  probe(id: string, path: string, art: string, sourceDir?: string): Promise<Probe> {
    if (this.mpv) return this.mpv.probe(id, path, art, sourceDir)
    return new Promise((res) => {
      this.probes.set(id, res)
      this.send({ cmd: "probe", id, path, art, size: 64 })
    })
  }

  stop() {
    if (this.mpv) return this.mpv.stop()
    this.send({ cmd: "quit" })
    this.proc?.kill()
  }
}
