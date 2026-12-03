import { mkdir, readdir, copyFile, rm, stat, rename } from "node:fs/promises"
import { join, extname, basename, resolve, dirname } from "node:path"
import { homedir } from "node:os"
import type { Helper } from "./helper"
import { findTool } from "./mpv"

export const HOME = resolve(process.env.MUSILOCAL_HOME ?? join(homedir(), "Music", "Musilocal"))
export const SONGS_DIR = join(HOME, "Songs")
export const ART_DIR = join(HOME, ".art")
const LIB_FILE = join(HOME, "library.json")
const STATE_FILE = join(HOME, "state.json")

/** Formats AVFoundation plays directly. */
const NATIVE_EXT = new Set([".mp3", ".m4a", ".aac", ".mp4", ".wav", ".aif", ".aiff", ".aifc", ".caf", ".flac", ".alac"])
/** Formats we convert to m4a with ffmpeg on import, if ffmpeg is installed. */
const CONVERT_EXT = new Set([".ogg", ".oga", ".opus", ".wma", ".webm", ".mka", ".ape", ".wv"])

export type Track = {
  id: string
  file: string // relative to HOME
  title: string
  artist: string
  album: string
  duration: number
  art: boolean
  added: number
  liked?: number
}

export type Playlist = { id: string; name: string; tracks: string[]; created: number }

export type SavedState = {
  volume: number
  muted: boolean
  shuffle: boolean
  repeat: "off" | "all" | "one"
  view?: string
  last?: { track: string; t: number; ids: string[]; ctx: string }
  panel?: "none" | "now" | "queue"
}

export class Library {
  tracks = new Map<string, Track>()
  playlists: Playlist[] = []
  version = 0
  private saveTimer: ReturnType<typeof setTimeout> | undefined

  static async open(): Promise<Library> {
    await mkdir(SONGS_DIR, { recursive: true })
    await mkdir(ART_DIR, { recursive: true })
    const lib = new Library()
    const f = Bun.file(LIB_FILE)
    if (await f.exists()) {
      const data = await f.json()
      for (const t of data.tracks ?? []) lib.tracks.set(t.id, t)
      lib.playlists = data.playlists ?? []
    }
    return lib
  }

  changed() {
    this.version++
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.saveNow(), 400)
  }

  async saveNow() {
    clearTimeout(this.saveTimer)
    const data = { tracks: [...this.tracks.values()], playlists: this.playlists }
    const tmp = LIB_FILE + ".tmp"
    await Bun.write(tmp, JSON.stringify(data))
    await rename(tmp, LIB_FILE)
  }

  path(t: Track) {
    return join(HOME, t.file)
  }

  artPath(id: string) {
    return join(ART_DIR, id + ".rgb")
  }

  liked(): Track[] {
    return [...this.tracks.values()].filter((t) => t.liked).sort((a, b) => b.liked! - a.liked!)
  }

  playlistTracks(p: Playlist): Track[] {
    return p.tracks.map((id) => this.tracks.get(id)).filter((t): t is Track => !!t)
  }

  search(q: string): Track[] {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return []
    return [...this.tracks.values()].filter((t) => {
      const hay = `${t.title} ${t.artist} ${t.album}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
  }

  toggleLike(id: string) {
    const t = this.tracks.get(id)
    if (!t) return
    t.liked = t.liked ? undefined : Date.now()
    this.changed()
  }

  uniqueName(name: string) {
    let n = name, i = 2
    while (this.playlists.some((p) => p.name === n)) n = `${name} ${i++}`
    return n
  }

  createPlaylist(name: string): Playlist {
    const p: Playlist = { id: newId(), name: this.uniqueName(name), tracks: [], created: Date.now() }
    this.playlists.push(p)
    this.changed()
    return p
  }

  renamePlaylist(p: Playlist, name: string) {
    name = name.trim()
    if (!name || name === p.name) return
    p.name = this.uniqueName(name)
    this.changed()
  }

  addToPlaylist(p: Playlist, ids: string[]) {
    for (const id of ids) if (!p.tracks.includes(id)) p.tracks.push(id)
    this.changed()
  }

  removeFromPlaylist(p: Playlist, id: string) {
    p.tracks = p.tracks.filter((x) => x !== id)
    this.changed()
    return this.collect()
  }

  moveInPlaylist(p: Playlist, from: number, to: number) {
    const [id] = p.tracks.splice(from, 1)
    p.tracks.splice(to, 0, id!)
    this.changed()
  }

  async deletePlaylist(p: Playlist) {
    this.playlists = this.playlists.filter((x) => x !== p)
    this.changed()
    return this.collect()
  }

  /** Removes songs that no playlist holds and nobody liked, deleting their copies. */
  async collect(): Promise<string[]> {
    const used = new Set(this.playlists.flatMap((p) => p.tracks))
    const gone: string[] = []
    for (const t of this.tracks.values()) {
      if (used.has(t.id) || t.liked) continue
      gone.push(t.id)
      this.tracks.delete(t.id)
      await rm(this.path(t), { force: true })
      await rm(this.artPath(t.id), { force: true })
    }
    if (gone.length) this.changed()
    return gone
  }

  async loadState(): Promise<SavedState> {
    const def: SavedState = { volume: 0.7, muted: false, shuffle: false, repeat: "off", panel: "now" }
    const f = Bun.file(STATE_FILE)
    if (!(await f.exists())) return def
    try {
      return { ...def, ...(await f.json()) }
    } catch {
      return def
    }
  }

  async saveState(s: SavedState) {
    await Bun.write(STATE_FILE, JSON.stringify(s))
  }
}

export function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
}

async function walk(dir: string, out: string[]) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
  for (const e of entries) {
    if (e.name.startsWith(".")) continue
    const p = join(dir, e.name)
    if (e.isDirectory()) await walk(p, out)
    else {
      const ext = extname(e.name).toLowerCase()
      if (NATIVE_EXT.has(ext) || CONVERT_EXT.has(ext)) out.push(p)
    }
  }
}

export async function findAudio(paths: string[]) {
  const out: string[] = []
  for (const p of paths) {
    const s = await stat(p).catch(() => null)
    if (!s) continue
    if (s.isDirectory()) await walk(p, out)
    else {
      const ext = extname(p).toLowerCase()
      if (NATIVE_EXT.has(ext) || CONVERT_EXT.has(ext)) out.push(p)
    }
  }
  return out
}

function safeName(s: string) {
  return s.replace(/[/:\\]/g, "-").replace(/^\.+/, "").trim().slice(0, 120) || "Untitled"
}

function guessFromName(file: string) {
  const name = basename(file, extname(file)).replace(/^\d+[\s.\-_]+/, "")
  const m = name.split(" - ")
  if (m.length >= 2) return { artist: m[0]!.trim(), title: m.slice(1).join(" - ").trim() }
  return { artist: "Unknown artist", title: name }
}

const ffmpeg = findTool("ffmpeg")

export type ImportProgress = { done: number; total: number; skipped: number }

/** Copies audio files into the library under a playlist's folder, reads their tags, and adds them. */
export async function importInto(
  lib: Library,
  helper: Helper,
  p: Playlist,
  sources: string[],
  onProgress: (pr: ImportProgress) => void,
) {
  const files = await findAudio(sources)
  const dir = join(SONGS_DIR, safeName(p.name) + "-" + p.id.slice(-4))
  await mkdir(dir, { recursive: true })
  const pr: ImportProgress = { done: 0, total: files.length, skipped: 0 }
  onProgress(pr)
  for (const src of files) {
    const id = newId()
    const ext = extname(src).toLowerCase()
    let destName = safeName(basename(src, extname(src)))
    let dest = join(dir, destName + ext)
    for (let i = 2; await Bun.file(dest).exists(); i++) dest = join(dir, `${destName} ${i}${ext}`)
    try {
      if (CONVERT_EXT.has(ext)) {
        if (!ffmpeg) throw new Error("needs ffmpeg")
        dest = dest.slice(0, -ext.length) + ".m4a"
        const proc = Bun.spawn([ffmpeg, "-loglevel", "error", "-y", "-i", src, "-map", "0:a", "-c:a", "aac", "-b:a", "256k", "-map_metadata", "0", dest], { stdout: "ignore", stderr: "ignore" })
        if ((await proc.exited) !== 0) throw new Error("convert failed")
      } else {
        await copyFile(src, dest)
      }
      const info = await helper.probe(id, dest, lib.artPath(id), dirname(src))
      if (!info.duration) throw new Error("unreadable")
      const g = guessFromName(src)
      const t: Track = {
        id,
        file: dest.slice(HOME.length + 1),
        title: info.title || g.title,
        artist: info.artist || g.artist,
        album: info.album || "",
        duration: info.duration,
        art: !!info.art,
        added: Date.now(),
      }
      lib.tracks.set(id, t)
      p.tracks.push(id)
      lib.changed()
    } catch {
      pr.skipped++
      await rm(dest, { force: true })
    }
    pr.done++
    onProgress(pr)
  }
  return pr
}

async function run(cmd: string[]) {
  try {
    const proc = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore" })
    const out = (await new Response(proc.stdout).text()).trim()
    await proc.exited
    return out
  } catch {
    return ""
  }
}

/**
 * Opens the system folder picker. Resolves to a folder path, null when cancelled,
 * or undefined when this system has no picker (the caller then asks for a path).
 */
export async function pickFolder(prompt: string): Promise<string | null | undefined> {
  let out = ""
  if (process.platform === "darwin") {
    out = await run(["osascript", "-e", `try
  POSIX path of (choose folder with prompt ${JSON.stringify(prompt)})
on error
  ""
end try`])
  } else if (process.platform === "win32") {
    const ps = `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = ${JSON.stringify(prompt).replace(/"/g, "'")}; if ($f.ShowDialog() -eq 'OK') { $f.SelectedPath }`
    out = await run(["powershell", "-NoProfile", "-STA", "-Command", ps])
  } else if (Bun.which("zenity")) {
    out = await run(["zenity", "--file-selection", "--directory", `--title=${prompt}`])
  } else if (Bun.which("kdialog")) {
    out = await run(["kdialog", "--getexistingdirectory", homedir(), "--title", prompt])
  } else return undefined
  return out ? out.replace(/[\\/]$/, "") : null
}

/** Shows a file in the system file manager. */
export function reveal(path: string) {
  try {
    if (process.platform === "darwin") Bun.spawn(["open", "-R", path])
    else if (process.platform === "win32") Bun.spawn(["explorer", `/select,${path}`])
    else Bun.spawn(["xdg-open", dirname(path)], { stdout: "ignore", stderr: "ignore" })
  } catch {}
}

/** Expands a leading ~ and strips quotes from a typed or pasted path. */
export function cleanPath(p: string) {
  p = p.trim().replace(/^["']|["']$/g, "")
  return p.startsWith("~") ? join(homedir(), p.slice(1)) : p
}
