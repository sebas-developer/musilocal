import { Renderable, MouseButton, type CliRenderer, type OptimizedBuffer, type MouseEvent, type RGBA } from "@opentui/core"
import { stat } from "node:fs/promises"
import { basename } from "node:path"
import { C, ICON, Painter, accentFrom, blurSource, col, rgb, toHex, fit, pixelate, rawLoaded, loadRaw, trackRaw, heartRaw, mosaic, placeholderRaw, setAccent, strWidth, type Art } from "./pixel"
import { cleanPath, importInto, pickFolder, reveal, type Library, type Playlist, type Track } from "./library"
import type { Player } from "./player"
import type { Helper } from "./helper"
import { findTool } from "./mpv"

const TOP = 3
const SEG = new Intl.Segmenter()
const FILE_MANAGER = process.platform === "darwin" ? "Show in Finder" : process.platform === "win32" ? "Show in Explorer" : "Show in folder"
const BAR = 4

type Rect = { x: number; y: number; w: number; h: number }
type Ptr = { x: number; y: number }
type DragPayload = { ids: string[]; label: string; from?: { kind: "playlist"; id: string; index: number } | { kind: "queue"; index: number } }
type Region = Rect & {
  id: string
  group?: string
  click?: (e: Ptr) => void
  dbl?: () => void
  menu?: (e: Ptr) => void
  drag?: (e: Ptr) => void
  release?: (e: Ptr) => void
  scroll?: (d: number) => void
  dragItem?: DragPayload
  drop?: (p: DragPayload) => void
  tip?: string
  block?: boolean
}
type MenuItem = { label: string; act?: () => void; sub?: MenuItem[]; danger?: boolean; check?: boolean }
type Menu = { x: number; y: number; items: MenuItem[]; sub?: number }
type Modal =
  | { kind: "rename"; title: string; value: string; ok: (v: string) => void }
  | { kind: "confirm"; title: string; body: string; okLabel: string; ok: () => void }
type View = { kind: "home" } | { kind: "liked" } | { kind: "playlist"; id: string } | { kind: "search" }
type SortKey = "title" | "album" | "added" | "duration"

export function fmtTime(s: number) {
  s = Math.max(0, Math.floor(s || 0))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`
}

function fmtTotal(s: number) {
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60)
  if (h) return `about ${h} hr ${m} min`
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} sec`
}

function fmtDate(ts: number) {
  const days = Math.floor((Date.now() - ts) / 86400000)
  if (days < 1) return "Today"
  if (days < 2) return "Yesterday"
  if (days < 7) return `${days} days ago`
  return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
}

function greeting() {
  const h = new Date().getHours()
  return h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"
}

function within(r: Rect, x: number, y: number) {
  return x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h
}

/** Splits a terminal paste of dropped files into paths ("a\ b.mp3" 'c d' or one per line). */
function parsePaths(s: string): string[] {
  const out: string[] = []
  const re = /'([^']*)'|"([^"]*)"|((?:\\.|[^\s])+)/g
  for (const m of s.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]!.replace(/\\(.)/g, "$1"))
  return out.map((p) => p.replace(/^file:\/\//, "")).map((p) => decodeURIComponent(p))
}

export class App extends Renderable {
  view: View = { kind: "home" }
  /** Set when the user opens a side panel; lets it cover the main view in narrow windows. */
  private panelForced = false
  /** Full-screen now playing view. */
  full = false
  panel: "none" | "now" | "queue" = "now"
  query = ""
  searchFocused = false
  selected: string | null = null
  sort: { key: SortKey; dir: 1 | -1 } | null = null

  private regions: Region[] = []
  private hoverId = ""
  private hoverGroup = ""
  private pointer = "default"
  private mouse: Ptr = { x: -1, y: -1 }
  private menu: Menu | null = null
  private modal: Modal | null = null
  private toast: { text: string; until: number } | null = null
  private importing: { name: string; done: number; total: number } | null = null
  private tipReady = false
  private tipTimer: ReturnType<typeof setTimeout> | undefined
  private lastDown = { id: "", at: 0 }
  private pressed: Region | null = null
  private dragStart: Ptr | null = null
  private dragging: { payload: DragPayload; x: number; y: number } | null = null
  private seekPreview: number | null = null
  private scroll = { side: 0, main: 0, panel: 0 }
  private maxScroll = { side: 0, main: 0, panel: 0 }
  private loading = new Set<string>()
  private p!: Painter

  onQuit: () => void = () => {}

  constructor(private renderer: CliRenderer, private lib: Library, private player: Player, private helper: Helper) {
    super(renderer, { width: "100%", height: "100%" })
  }

  // ---------- state helpers ----------

  refresh() {
    this.requestRender()
  }

  private viewKey(v: View = this.view) {
    return v.kind === "playlist" ? "pl:" + v.id : v.kind
  }

  private go(v: View) {
    this.view = v
    this.scroll.main = 0
    this.selected = null
    this.sort = null
    this.menu = null
    this.panelForced = false
    if (v.kind !== "search") this.searchFocused = false
    this.refresh()
  }

  private playlistById(id: string) {
    return this.lib.playlists.find((p) => p.id === id)
  }

  private ctxName(key: string) {
    if (key === "liked") return "Liked Songs"
    if (key === "search") return "Search"
    if (key.startsWith("pl:")) return this.playlistById(key.slice(3))?.name ?? "Playlist"
    return "Library"
  }

  private flash(text: string) {
    this.toast = { text, until: Date.now() + 2600 }
    setTimeout(() => this.refresh(), 2700)
    this.refresh()
  }

  /** Pixelated art for a track, loading it in the background on first use. */
  private art(t: Track | undefined, size: number): Art {
    if (!t) return pixelate("none", placeholderRaw("musilocal"), size)
    if (t.art && !rawLoaded(t.id) && !this.loading.has(t.id)) {
      this.loading.add(t.id)
      loadRaw(t.id, this.lib.artPath(t.id)).then(() => {
        this.loading.delete(t.id)
        this.refresh()
      })
    }
    const raw = trackRaw(t.id, t.album || t.title)
    return pixelate(rawLoaded(t.id) ? t.id : "ph:" + (t.album || t.title), raw, size)
  }

  private playlistArt(p: Playlist, size: number): Art {
    const tracks = this.lib.playlistTracks(p)
    const seen = new Set<string>()
    const covers: Track[] = []
    for (const t of tracks) {
      const k = t.album || t.id
      if (seen.has(k)) continue
      seen.add(k)
      covers.push(t)
      if (covers.length === 4) break
    }
    if (covers.length === 0) return pixelate("pl-empty:" + p.id, placeholderRaw(p.name), size)
    if (covers.length < 4) return this.art(covers[0], size)
    const ready = covers.every((t) => !t.art || rawLoaded(t.id))
    covers.forEach((t) => this.art(t, 4))
    if (!ready) return this.art(covers[0], size)
    const key = "mosaic:" + covers.map((t) => t.id).join(",")
    return pixelate(key, mosaic(covers.map((t) => trackRaw(t.id, t.album || t.title))), size)
  }

  private likedArt(size: number) {
    return pixelate("liked", heartRaw(), size)
  }

  private viewTracks(): Track[] {
    const v = this.view
    let list: Track[] =
      v.kind === "liked" ? this.lib.liked()
      : v.kind === "playlist" ? (this.playlistById(v.id) ? this.lib.playlistTracks(this.playlistById(v.id)!) : [])
      : v.kind === "search" ? this.lib.search(this.query)
      : []
    if (this.sort) {
      const { key, dir } = this.sort
      list = [...list].sort((a, b) => {
        const va = key === "title" ? a.title.toLowerCase() : key === "album" ? a.album.toLowerCase() : key === "added" ? a.added : a.duration
        const vb = key === "title" ? b.title.toLowerCase() : key === "album" ? b.album.toLowerCase() : key === "added" ? b.added : b.duration
        return (va < vb ? -1 : va > vb ? 1 : 0) * dir
      })
    }
    return list
  }

  private isCtxPlaying(key: string) {
    return this.player.ctx === key && this.player.playing
  }

  private playOrToggle(ids: string[], key: string) {
    if (this.player.ctx === key && this.player.current) return this.player.toggle()
    this.player.playList(ids, this.player.shuffle ? -1 : 0, key)
  }

  // ---------- actions ----------

  async importFolder(target?: Playlist) {
    if (this.importing) return this.flash("Already importing, hang on")
    const prompt = target ? `Import songs into “${target.name}”` : "Choose a folder to import as a playlist"
    const folder = await pickFolder(prompt)
    if (folder === undefined) {
      // No system picker here: ask for a path (paste or drag a folder into the terminal works too).
      this.modal = { kind: "rename", title: "Folder to import (paste or drag it here)", value: "", ok: (v) => v.trim() && this.importPaths([cleanPath(v)], target) }
      return this.refresh()
    }
    if (!folder) return
    await this.importPaths([folder], target)
  }

  async importPaths(paths: string[], target?: Playlist) {
    if (this.importing) return
    if (this.helper.kind === "mpv" && !findTool("ffprobe")) return this.flash("Install ffmpeg to import songs (see the README)")
    const p = target ?? this.lib.createPlaylist(basename(paths[0]!).replace(/\.[^.]+$/, "") || "New Playlist")
    if (!target) this.go({ kind: "playlist", id: p.id })
    this.importing = { name: p.name, done: 0, total: 0 }
    this.refresh()
    const res = await importInto(this.lib, this.helper, p, paths, (pr) => {
      this.importing = { name: p.name, done: pr.done, total: pr.total }
      this.refresh()
    })
    this.importing = null
    if (res.total === 0) {
      if (!target && p.tracks.length === 0) await this.lib.deletePlaylist(p), this.go({ kind: "home" })
      return this.flash("No songs found in that folder")
    }
    const added = res.total - res.skipped
    this.flash(`Added ${added} song${added === 1 ? "" : "s"} to ${p.name}` + (res.skipped ? ` · ${res.skipped} skipped` : ""))
  }

  private async deletePlaylist(p: Playlist) {
    this.modal = {
      kind: "confirm",
      title: `Delete “${fit(p.name, 30)}”?`,
      body: "Songs that are not in another playlist or in Liked Songs will be removed from the Musilocal folder.",
      okLabel: "Delete",
      ok: async () => {
        if (this.view.kind === "playlist" && this.view.id === p.id) this.go({ kind: "home" })
        const gone = await this.lib.deletePlaylist(p)
        this.player.forget(gone)
        this.flash(`Deleted ${p.name}`)
      },
    }
    this.refresh()
  }

  private renamePlaylist(p: Playlist) {
    this.modal = { kind: "rename", title: "Rename playlist", value: p.name, ok: (v) => this.lib.renamePlaylist(p, v) }
    this.refresh()
  }

  private addTo(p: Playlist, ids: string[]) {
    const before = p.tracks.length
    this.lib.addToPlaylist(p, ids)
    const n = p.tracks.length - before
    this.flash(n ? `Added to ${p.name}` : `Already in ${p.name}`)
  }

  private trackMenu(t: Track, e: Ptr, ids: string[], index: number, playlist?: Playlist) {
    const items: MenuItem[] = [
      { label: "Play", act: () => this.player.playList(ids, index, this.viewKey()) },
      { label: "Play next", act: () => (this.player.playNext(t.id), this.flash("Playing next")) },
      { label: "Add to queue", act: () => (this.player.addToQueue(t.id), this.flash("Added to queue")) },
      {
        label: "Add to playlist",
        sub: [
          { label: "+ New playlist", act: () => this.addTo(this.lib.createPlaylist("New Playlist"), [t.id]) },
          ...this.lib.playlists.map((p) => ({ label: p.name, act: () => this.addTo(p, [t.id]) })),
        ],
      },
      { label: t.liked ? "Remove from Liked Songs" : "Save to Liked Songs", act: () => this.lib.toggleLike(t.id) },
      { label: FILE_MANAGER, act: () => reveal(this.lib.path(t)) },
    ]
    if (playlist)
      items.push({
        label: "Remove from this playlist",
        danger: true,
        act: async () => this.player.forget(await this.lib.removeFromPlaylist(playlist, t.id)),
      })
    this.openMenu(e, items)
  }

  private playlistMenu(p: Playlist, e: Ptr) {
    this.openMenu(e, [
      { label: "Play", act: () => this.player.playList(p.tracks, this.player.shuffle ? -1 : 0, "pl:" + p.id) },
      { label: "Import folder into playlist…", act: () => this.importFolder(p) },
      { label: "Rename", act: () => this.renamePlaylist(p) },
      { label: FILE_MANAGER, act: () => { const t = this.lib.playlistTracks(p)[0]; if (t) reveal(this.lib.path(t)) } },
      { label: "Delete", danger: true, act: () => this.deletePlaylist(p) },
    ])
  }

  private openMenu(e: Ptr, items: MenuItem[]) {
    this.menu = { x: e.x, y: e.y, items }
    this.refresh()
  }

  // ---------- input ----------

  handleKey(k: { name: string; sequence: string; ctrl: boolean; meta: boolean; shift: boolean }) {
    const m = this.modal
    if (m) {
      if (k.name === "escape") this.modal = null
      else if (k.name === "return") (this.modal = null), m.kind === "rename" ? m.ok(m.value) : m.ok()
      else if (m.kind === "rename") {
        if (k.name === "backspace") m.value = [...m.value].slice(0, -1).join("")
        else if (k.sequence && k.sequence >= " " && !k.ctrl && !k.meta && k.sequence.length <= 4) m.value += k.sequence
      }
      return this.refresh()
    }
    if (this.searchFocused) {
      if (k.name === "escape") (this.query = ""), (this.searchFocused = false), this.go({ kind: "home" })
      else if (k.name === "return") this.searchFocused = false
      else if (k.name === "backspace") {
        this.query = [...this.query].slice(0, -1).join("")
        if (!this.query) this.go({ kind: "home" }), (this.searchFocused = true)
      } else if (k.sequence && k.sequence >= " " && !k.ctrl && !k.meta && k.sequence.length <= 4) {
        this.query += k.sequence
        if (this.view.kind !== "search") this.go({ kind: "search" })
        this.searchFocused = true
        this.scroll.main = 0
      }
      return this.refresh()
    }
    if (this.menu && k.name === "escape") return (this.menu = null), this.refresh()
    if (this.full && k.name === "escape") return (this.full = false), this.refresh()
    if (k.name === "f" && !k.ctrl && !k.meta) return this.setFull(!this.full)
    if (k.name === "space") this.player.toggle()
    else if (k.name === "/") (this.searchFocused = true), this.refresh()
    else if (k.name === "right") this.player.seek(this.player.t + 5)
    else if (k.name === "left") this.player.seek(this.player.t - 5)
  }

  async pasteText(text: string) {
    const paths = parsePaths(text.trim())
    const ok: string[] = []
    for (const p of paths) if (await stat(p).catch(() => null)) ok.push(p)
    if (ok.length) {
      const target = this.view.kind === "playlist" ? this.playlistById(this.view.id) : undefined
      return this.importPaths(ok, target)
    }
    if (this.searchFocused || this.modal?.kind === "rename") {
      const clean = text.replace(/[\r\n]+/g, " ")
      if (this.modal?.kind === "rename") this.modal.value += clean
      else (this.query += clean), this.view.kind !== "search" && this.go({ kind: "search" }), (this.searchFocused = true)
      this.refresh()
    }
  }

  private hit(x: number, y: number): Region | null {
    for (let i = this.regions.length - 1; i >= 0; i--) {
      const r = this.regions[i]!
      if (within(r, x, y)) return r
    }
    return null
  }

  private setHover(r: Region | null) {
    const id = r?.id ?? ""
    const group = r?.group ?? id
    if (id === this.hoverId && group === this.hoverGroup) return
    this.hoverId = id
    this.hoverGroup = group
    this.tipReady = false
    clearTimeout(this.tipTimer)
    if (r?.tip) this.tipTimer = setTimeout(() => ((this.tipReady = true), this.refresh()), 650)
    const want = r && (r.click || r.dbl || r.drag || r.dragItem) ? "pointer" : "default"
    if (want !== this.pointer) {
      this.pointer = want
      this.renderer.setMousePointer(want as "pointer")
    }
    this.refresh()
  }

  protected override onMouseEvent(e: MouseEvent) {
    const pt = { x: e.x, y: e.y }
    this.mouse = pt
    switch (e.type) {
      case "move":
      case "over":
        this.setHover(this.hit(e.x, e.y))
        break
      case "down": {
        const r = this.hit(e.x, e.y)
        if (e.button === MouseButton.RIGHT) {
          if (r?.menu) r.menu(pt)
          else if (this.menu) (this.menu = null), this.refresh()
          return
        }
        if (e.button !== MouseButton.LEFT) return
        if (this.searchFocused && r?.id !== "search") (this.searchFocused = false), this.refresh()
        this.pressed = r
        this.dragStart = pt
        if (!r) return
        const now = Date.now()
        const isDbl = r.dbl && this.lastDown.id === r.id && now - this.lastDown.at < 400
        this.lastDown = { id: r.id, at: isDbl ? 0 : now }
        if (isDbl) r.dbl!()
        else r.click?.(pt)
        this.refresh()
        break
      }
      case "drag": {
        const r = this.pressed
        if (!r) return
        if (r.drag) return r.drag(pt)
        if (r.dragItem && this.dragStart) {
          if (!this.dragging && Math.abs(e.x - this.dragStart.x) + Math.abs(e.y - this.dragStart.y) < 2) return
          this.dragging = { payload: r.dragItem, x: e.x, y: e.y }
          this.setHover(this.hit(e.x, e.y))
          this.refresh()
        }
        break
      }
      case "up":
      case "drag-end": {
        const r = this.pressed
        this.pressed = null
        if (this.dragging) {
          const target = this.hit(e.x, e.y)
          const payload = this.dragging.payload
          this.dragging = null
          target?.drop?.(payload)
          this.refresh()
        }
        r?.release?.(pt)
        break
      }
      case "scroll": {
        const d = e.scroll?.direction === "up" ? -1 : e.scroll?.direction === "down" ? 1 : 0
        if (!d) return
        for (let i = this.regions.length - 1; i >= 0; i--) {
          const r = this.regions[i]!
          if (within(r, e.x, e.y) && (r.scroll || r.block)) {
            r.scroll?.(d * Math.max(1, e.scroll?.delta ?? 1))
            break
          }
        }
        this.setHover(this.hit(e.x, e.y))
        break
      }
    }
  }

  private reg(r: Region) {
    this.regions.push(r)
    return r
  }

  private hov(id: string) {
    return this.hoverId === id && !this.dragging
  }

  // ---------- drawing ----------

  protected override renderSelf(buffer: OptimizedBuffer) {
    const p = (this.p = new Painter(buffer))
    this.regions = []
    this.updateAccent()
    this.syncAnim()
    const W = p.w, H = p.h
    p.fill(0, 0, W, H, C.bg)
    if (W < 60 || H < 16) {
      p.text("make the window a bit bigger", 2, 1, C.text, C.bg)
      p.text(`${W}x${H}, needs 60x16`, 2, 2, C.dim, C.bg)
      return
    }
    if (this.full) this.drawFull(W, H)
    else {
      const L = this.layout(W, H)
      this.drawNav(L.top)
      if (L.side) this.drawSidebar(L.side)
      if (L.main) this.drawMain(L.main)
      if (L.right) this.panel === "queue" ? this.drawQueue(L.right) : this.drawNow(L.right)
      this.drawBar({ x: 0, y: H - BAR, w: W, h: BAR })
    }
    p.reset()
    this.drawToast(W, H)
    if (this.menu) this.drawMenu(this.menu)
    if (this.modal) this.drawModal(this.modal, W, H)
    this.drawTip()
    if (this.dragging) this.drawDragGhost()
    // Hover may have moved under a still pointer after layout changes.
    const r = this.hit(this.mouse.x, this.mouse.y)
    if ((r?.id ?? "") !== this.hoverId) queueMicrotask(() => this.setHover(this.hit(this.mouse.x, this.mouse.y)))
  }

  private accentKey = ""

  /** Re-tints the UI from the playing song's cover whenever the song (or its art) changes. */
  private updateAccent() {
    const t = this.player.track
    const key = t ? t.id + (rawLoaded(t.id) ? ":art" : "") : ""
    if (key === this.accentKey) return
    this.accentKey = key
    if (!t) return setAccent(null)
    this.art(t, 4)
    setAccent(accentFrom(trackRaw(t.id, t.album || t.title)))
  }

  private layout(W: number, H: number) {
    const y = TOP, h = H - TOP - BAR
    const sideW = W >= 120 ? 34 : W >= 95 ? 28 : 0
    const wantPanel = this.panel !== "none"
    const panelW = wantPanel ? (W >= 160 ? 40 : W >= 130 ? 34 : 0) : 0
    const side = sideW ? { x: 0, y, w: sideW, h } : null
    const mainX = side ? sideW + 1 : 0
    const mainEnd = panelW ? W - panelW - 1 : W
    const mainR = { x: mainX, y, w: mainEnd - mainX, h }
    const right = panelW ? { x: W - panelW, y, w: panelW, h } : null
    const top = { x: 0, y: 0, w: W, h: TOP }
    // No room for a side panel: it covers the main view, but only when just asked for.
    if (wantPanel && !panelW && this.panelForced) return { top, side, main: null, right: mainR }
    return { top, side, main: mainR, right }
  }

  /** Icon button: dim, brighter on hover, accent when on. */
  private iconBtn(id: string, icon: string, x: number, y: number, on: boolean, act: () => void, tip: string, bg?: string) {
    const fg = on ? C.accent : this.hov(id) ? C.text : this.cellBg ? "#c8c8c8" : C.dim
    if (bg) this.p.text(icon, x, y, fg, bg)
    else this.txt(icon, x, y, fg)
    this.reg({ x: x - 1, y, w: 3, h: 1, id, click: act, tip })
  }

  /** Inverted text button, e.g. " ▶ play ". Returns its width. */
  private chip(id: string, label: string, x: number, y: number, act: () => void, opts: { tip?: string; danger?: boolean; quiet?: boolean } = {}) {
    const p = this.p
    const w = strWidth(label) + 2
    const h = this.hov(id)
    const bg = opts.quiet ? (h ? C.hover : C.raised) : opts.danger ? (h ? "#ff8a80" : C.red) : h ? C.accentHi : C.accent
    const fg = opts.quiet ? (h ? C.text : C.dim) : C.ink
    p.fill(x, y, w, 1, bg)
    p.text(label, x + 1, y, fg, bg, 99, opts.quiet ? 0 : 1)
    this.reg({ x, y, w, h: 1, id, click: act, tip: opts.tip })
    return w
  }

  private section(label: string, x: number, y: number, max: number, bg: string = C.panel) {
    const w = this.p.text("## ", x, y, C.faint, bg)
    this.p.text(label, x + w, y, C.text, bg, max - w, 1)
  }

  private drawNav(r: Rect) {
    const p = this.p
    p.box(r.x, r.y, r.w, r.h, { label: "~/nav" })
    const y = r.y + 1
    this.iconBtn("home", ICON.home, 3, y, this.view.kind === "home", () => this.go({ kind: "home" }), "Home")
    p.cell(6, y, "│", C.border, C.panel)

    // Search field
    const sx = 8
    const statsTxt = `${this.lib.tracks.size} songs · ${this.lib.playlists.length} playlists`
    const sw = Math.max(20, Math.min(64, r.w - sx - strWidth(statsTxt) - 6))
    const focused = this.searchFocused
    const sbg = focused ? C.raised : this.hov("search") ? C.hover : C.panel
    p.fill(sx, y, sw, 1, sbg)
    p.text(ICON.search, sx + 1, y, focused ? C.accent : C.dim, sbg)
    const tx = sx + 4, room = sw - 7
    if (this.query) {
      const shown = strWidth(this.query) > room - 1 ? "…" + [...this.query].slice(-(room - 2)).join("") : this.query
      const w = p.text(shown, tx, y, C.text, sbg, room)
      if (focused) p.cell(tx + w, y, "▏", C.accent, sbg)
    } else {
      if (focused) p.cell(tx, y, "▏", C.accent, sbg)
      p.text("What do you want to play?", tx + (focused ? 1 : 0), y, C.faint, sbg, room)
    }
    this.reg({
      x: sx, y, w: sw, h: 1, id: "search",
      click: () => {
        if (this.query && this.view.kind !== "search") this.go({ kind: "search" })
        this.searchFocused = true
      },
    })
    if (this.query) this.iconBtn("clear", ICON.close, sx + sw - 2, y, false, () => ((this.query = ""), (this.searchFocused = false), this.go({ kind: "home" })), "Clear search", sbg)
    if (r.w - sx - sw > strWidth(statsTxt) + 4) p.text(statsTxt, r.w - 3 - strWidth(statsTxt), y, C.faint, C.panel)
  }

  private scrollbar(x: number, y: number, h: number, pos: number, max: number) {
    if (max <= 0 || h < 2) return
    const th = Math.max(1, Math.round((h * h) / (h + max)))
    const ty = Math.round((pos / max) * (h - th))
    for (let i = 0; i < th; i++) this.p.cell(x, y + ty + i, "┃", C.borderHi, C.panel)
  }

  private drawSidebar(r: Rect) {
    const p = this.p
    p.box(r.x, r.y, r.w, r.h, { label: "~/library" })
    this.reg({ ...r, id: "side", block: true, scroll: (d) => ((this.scroll.side = Math.max(0, Math.min(this.maxScroll.side, this.scroll.side + d * 3))), this.refresh()) })
    p.text("Your Library", r.x + 2, r.y + 1, C.text, C.panel, r.w - 14, 1)
    const addLabel = ICON.plus + "  Import"
    const ax = r.x + r.w - 2 - strWidth(addLabel)
    p.text(addLabel, ax, r.y + 1, this.hov("add") ? C.accent : C.dim, C.panel)
    this.reg({ x: ax - 1, y: r.y + 1, w: strWidth(addLabel) + 2, h: 1, id: "add", click: () => this.importFolder(), tip: "Import a folder as a playlist" })

    const listY = r.y + 3, listH = r.h - 4
    const items: { key: string; name: string; sub: string; art: Art; playlist?: Playlist }[] = [
      { key: "liked", name: "Liked Songs", sub: `playlist · ${this.lib.liked().length} songs`, art: this.likedArt(4) },
      ...this.lib.playlists.map((pl) => ({ key: "pl:" + pl.id, name: pl.name, sub: `playlist · ${pl.tracks.length} songs`, art: this.playlistArt(pl, 4), playlist: pl })),
    ]
    const stride = 3
    const extra = this.lib.playlists.length ? 0 : 7
    this.maxScroll.side = Math.max(0, items.length * stride + extra - listH)
    this.scroll.side = Math.min(this.scroll.side, this.maxScroll.side)
    p.setClip(r.x + 1, listY, r.w - 2, listH)
    items.forEach((it, i) => {
      const y = listY + i * stride - this.scroll.side
      if (y + 2 <= listY || y >= listY + listH) return
      const id = "side:" + it.key
      const active = this.viewKey() === it.key
      const dropHere = this.dragging && this.hoverId === id
      const bg = dropHere ? C.sel : active ? C.sel : this.hov(id) ? C.hover : C.panel
      p.fill(r.x + 1, y, r.w - 2, 2, bg)
      if (active || dropHere) for (let k = 0; k < 2; k++) p.cell(r.x + 1, y + k, "▌", C.accent, bg)
      p.image(it.art.px, 4, 4, r.x + 3, y)
      const playingHere = this.player.ctx === it.key && this.player.current
      const nameW = r.w - 11 - (playingHere ? 3 : 0)
      p.text(it.name, r.x + 8, y, active ? C.accent : C.text, bg, nameW, active ? 1 : 0)
      p.text(it.sub, r.x + 8, y + 1, C.dim, bg, nameW)
      if (playingHere) p.text(this.player.playing ? ICON.volHigh : ICON.pause, r.x + r.w - 4, y, C.accent, bg)
      const ry = Math.max(y, listY), rh = Math.min(y + 2, listY + listH) - ry
      if (rh > 0)
        this.reg({
          x: r.x + 1, y: ry, w: r.w - 2, h: rh, id,
          click: () => this.go(it.playlist ? { kind: "playlist", id: it.playlist.id } : { kind: "liked" }),
          dbl: () => {
            const ids = it.playlist ? it.playlist.tracks : this.lib.liked().map((t) => t.id)
            this.player.playList(ids, this.player.shuffle ? -1 : 0, it.key)
          },
          menu: (e) => (it.playlist ? this.playlistMenu(it.playlist, e) : this.openMenu(e, [{ label: "Play", act: () => this.player.playList(this.lib.liked().map((t) => t.id), 0, "liked") }])),
          drop: (pl) => {
            if (it.playlist) this.addTo(it.playlist, pl.ids)
            else for (const tid of pl.ids) if (!this.lib.tracks.get(tid)?.liked) this.lib.toggleLike(tid)
          },
        })
    })
    if (!this.lib.playlists.length) {
      const y = listY + items.length * stride + 1 - this.scroll.side
      this.section("First playlist", r.x + 2, y, r.w - 4)
      p.text("Pick a folder of songs. They get", r.x + 2, y + 1, C.dim, C.panel, r.w - 4)
      p.text("copied into ~/Music/Musilocal.", r.x + 2, y + 2, C.dim, C.panel, r.w - 4)
      this.chip("side-import", ICON.plus + "  Import folder", r.x + 2, y + 4, () => this.importFolder())
    }
    p.reset()
    this.scrollbar(r.x + r.w - 1, listY, listH, this.scroll.side, this.maxScroll.side)
  }

  private drawMain(r: Rect) {
    const p = this.p
    const v = this.view
    const label = v.kind === "home" ? "~/home" : v.kind === "liked" ? "~/liked" : v.kind === "search" ? "~/search" : "~/playlist"
    p.box(r.x, r.y, r.w, r.h, { label })
    this.reg({ ...r, id: "main", block: true, scroll: (d) => ((this.scroll.main = Math.max(0, Math.min(this.maxScroll.main, this.scroll.main + d * 3))), this.refresh()) })
    p.setClip(r.x + 1, r.y + 1, r.w - 2, r.h - 2)
    const contentH = v.kind === "home" ? this.drawHome(r) : v.kind === "search" ? this.drawSearch(r) : this.drawListPage(r)
    p.reset()
    this.maxScroll.main = Math.max(0, contentH - (r.h - 2))
    if (this.scroll.main > this.maxScroll.main) (this.scroll.main = this.maxScroll.main), queueMicrotask(() => this.refresh())
    this.scrollbar(r.x + r.w - 1, r.y + 1, r.h - 2, this.scroll.main, this.maxScroll.main)
  }

  private drawHome(r: Rect): number {
    const p = this.p
    const x0 = r.x + 3, W = r.w - 6
    const y0 = r.y + 1 - this.scroll.main
    let y = y0 + 1
    const now = new Date()
    const clock = `[${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}]`
    let x = x0
    x += p.text("musilocal", x, y, C.accent, C.panel, W, 1)
    x += p.text(":~ $ ", x, y, C.dim, C.panel)
    x += p.text(greeting().toLowerCase(), x, y, C.text, C.panel)
    p.text("  " + clock, x, y, C.faint, C.panel)
    y += 2
    if (!this.lib.playlists.length && !this.lib.tracks.size) {
      this.section("Empty library", x0, y, W)
      p.text("Import a folder of songs to make your first playlist.", x0, y + 1, C.dim, C.panel, W)
      p.text("Files are copied into ~/Music/Musilocal; the originals stay put.", x0, y + 2, C.dim, C.panel, W)
      this.chip("home-import", ICON.plus + "  Import folder", x0, y + 4, () => this.importFolder())
      return y + 6 - y0
    }
    this.section("Your playlists", x0, y, W)
    y += 2
    const tiles: { key: string; name: string; sub: string; art: Art; ids: () => string[]; open: () => void }[] = [
      { key: "liked", name: "Liked Songs", sub: `${this.lib.liked().length} songs`, art: this.likedArt(4), ids: () => this.lib.liked().map((t) => t.id), open: () => this.go({ kind: "liked" }) },
      ...this.lib.playlists.map((pl) => ({ key: "pl:" + pl.id, name: pl.name, sub: `${pl.tracks.length} songs`, art: this.playlistArt(pl, 4), ids: () => pl.tracks, open: () => this.go({ kind: "playlist", id: pl.id }) })),
    ]
    const cols = W >= 100 ? 4 : W >= 72 ? 3 : W >= 46 ? 2 : 1
    const gap = 1
    const tw = Math.floor((W - gap * (cols - 1)) / cols)
    tiles.forEach((t, i) => {
      const tx = x0 + (i % cols) * (tw + gap)
      const ty = y + Math.floor(i / cols) * 3
      const id = "tile:" + t.key
      const hv = this.hoverGroup === id
      const bg = hv ? C.hover : C.raised
      p.fill(tx, ty, tw, 2, bg)
      p.image(t.art.px, 4, 4, tx, ty)
      const here = this.player.ctx === t.key && this.player.current
      p.text(t.name, tx + 5, ty, here ? C.accent : C.text, bg, tw - 9, 1)
      p.text(t.sub, tx + 5, ty + 1, C.dim, bg, tw - 9)
      this.reg({ x: tx, y: ty, w: tw, h: 2, id, click: t.open, dbl: () => this.player.playList(t.ids(), 0, t.key) })
      const playing = this.isCtxPlaying(t.key)
      if (hv || playing) {
        const bid = id + ":play"
        p.text(playing ? ICON.pause : ICON.play, tx + tw - 3, ty, this.hov(bid) ? C.accentHi : C.accent, bg)
        this.reg({ x: tx + tw - 4, y: ty, w: 3, h: 2, id: bid, group: id, click: () => this.playOrToggle(t.ids(), t.key), tip: playing ? "Pause" : `Play ${t.name}` })
      }
    })
    y += Math.ceil(tiles.length / cols) * 3 + 1
    const recent = [...this.lib.tracks.values()].sort((a, b) => b.added - a.added).slice(0, 20)
    if (recent.length) {
      this.section("Recently added", x0, y, W)
      y += 2
      y += this.drawTable(r, y, recent, "recent", undefined, true)
    }
    return y - y0 + 1
  }

  private drawSearch(r: Rect): number {
    const p = this.p
    const x0 = r.x + 3, W = r.w - 6
    const y0 = r.y + 1 - this.scroll.main
    let y = y0 + 1
    const list = this.viewTracks()
    if (!list.length) {
      this.section(`No results for “${this.query}”`, x0, y, W)
      p.text("Check the spelling, or try fewer words.", x0, y + 1, C.dim, C.panel, W)
      return 3
    }
    this.section("Songs", x0, y, W)
    p.text(`${list.length} match${list.length === 1 ? "" : "es"} for “${this.query}”`, x0 + 10, y, C.dim, C.panel, W - 10)
    y += 2
    y += this.drawTable(r, y, list, "search", undefined, true)
    return y - y0 + 1
  }

  private drawListPage(r: Rect): number {
    const p = this.p
    const v = this.view
    const playlist = v.kind === "playlist" ? this.playlistById(v.id) : undefined
    if (v.kind === "playlist" && !playlist) {
      queueMicrotask(() => this.go({ kind: "home" }))
      return 0
    }
    const key = this.viewKey()
    const tracks = this.viewTracks()
    const name = playlist ? playlist.name : "Liked Songs"
    const x0 = r.x + 3, W = r.w - 6
    const y0 = r.y + 1 - this.scroll.main
    const artPx = 12
    const art = playlist ? this.playlistArt(playlist, artPx) : this.likedArt(artPx)
    p.image(art.px, artPx, artPx, x0, y0 + 1)
    const tx = x0 + artPx + 3, tw = W - artPx - 3
    const total = tracks.reduce((s, t) => s + t.duration, 0)
    p.text("## playlist", tx, y0 + 1, C.faint, C.panel, tw)
    p.text(name, tx, y0 + 2, C.accent, C.panel, tw, 1)
    p.text(`${tracks.length} song${tracks.length === 1 ? "" : "s"}` + (tracks.length ? ` · ${fmtTotal(total)}` : ""), tx, y0 + 3, C.dim, C.panel, tw)
    // Actions, on the cover's last row
    const ay = y0 + 6
    const playing = this.isCtxPlaying(key)
    const ids = tracks.map((t) => t.id)
    let ax = tx
    ax += this.chip("page-play", playing ? ICON.pause + "  Pause" : ICON.play + "  Play", ax, ay, () => this.playOrToggle(ids, key), { tip: playing ? "Pause" : `Play ${name}` }) + 2
    this.iconBtn("page-shuffle", ICON.shuffle, ax, ay, this.player.shuffle, () => this.player.toggleShuffle(), this.player.shuffle ? "Disable shuffle" : "Enable shuffle")
    ax += 4
    if (playlist) {
      this.iconBtn("page-more", ICON.dots, ax, ay, false, () => {}, `More options for ${name}`)
      const more = this.regions[this.regions.length - 1]!
      more.click = (e) => this.playlistMenu(playlist, e)
      ax += 4
      const lab = ICON.plus + "  Add songs"
      p.text(lab, ax, ay, this.hov("page-import") ? C.accent : C.dim, C.panel)
      this.reg({ x: ax - 1, y: ay, w: strWidth(lab) + 2, h: 1, id: "page-import", click: () => this.importFolder(playlist), tip: "Import a folder into this playlist" })
    }
    let y = y0 + 8
    if (!tracks.length) {
      this.section(playlist ? "Empty playlist" : "No liked songs yet", x0, y, W)
      p.text(playlist ? "Use “Add songs” to import a folder, or drag songs here from another list." : `Save songs with the ${ICON.heartOutline}  on any song.`, x0, y + 1, C.dim, C.panel, W)
      return y + 3 - y0
    }
    y += this.drawTable(r, y, tracks, key, playlist, true)
    return y - y0 + 1
  }

  /** Track table with one row per song. Returns rows used. */
  private drawTable(r: Rect, y: number, tracks: Track[], key: string, playlist: Playlist | undefined, header: boolean): number {
    const p = this.p
    const x0 = r.x + 2, W = r.w - 4
    const showArtist = W >= 50, showAlbum = W >= 80, showDate = W >= 112
    const numW = 4, swW = 3, heartW = 3, durW = 6, dateW = showDate ? 13 : 0
    const flex = W - numW - swW - heartW - durW - dateW
    const titleW = showAlbum ? Math.floor(flex * 0.42) : showArtist ? Math.floor(flex * 0.58) : flex
    const artistW = showAlbum ? Math.floor(flex * 0.29) : showArtist ? flex - titleW : 0
    const albumW = showAlbum ? flex - titleW - artistW : 0
    const xTitle = x0 + numW + swW, xArtist = xTitle + titleW, xAlbum = xArtist + artistW, xDate = xAlbum + albumW
    const xHeart = x0 + W - heartW - durW, xDur = x0 + W - durW
    const ids = tracks.map((t) => t.id)
    const viewTop = r.y + 1
    const playKey = key === "recent" ? "library" : key
    let used = 0
    const colHeader = (hy: number) => {
      p.fill(r.x + 1, hy, r.w - 2, 2, C.panel)
      const sortCol = (label: string, k: SortKey | null, x: number, w: number) => {
        const id = "sort:" + label
        const on = k && this.sort?.key === k
        const lab = label + (on ? (this.sort!.dir === 1 ? " ↑" : " ↓") : "")
        p.text(lab, x, hy, on ? C.accent : k && this.hov(id) ? C.text : C.dim, C.panel, w - 1)
        if (k && key !== "recent")
          this.reg({
            x, y: hy, w: Math.max(3, strWidth(lab)), h: 1, id,
            click: () => {
              this.sort = !on ? { key: k, dir: 1 } : this.sort!.dir === 1 ? { key: k, dir: -1 } : null
              this.refresh()
            },
          })
      }
      p.text("#", x0 + 2, hy, C.dim, C.panel)
      sortCol("title", "title", xTitle, titleW)
      if (showArtist) sortCol("artist", null, xArtist, artistW)
      if (showAlbum) sortCol("album", "album", xAlbum, albumW)
      if (showDate) sortCol("added", "added", xDate, dateW)
      sortCol(ICON.clock, "duration", xDur + 3, durW)
      for (let i = 0; i < W; i++) p.cell(x0 + i, hy + 1, "─", C.border, C.panel)
    }
    if (header) {
      colHeader(y)
      used += 2
    }
    const rowsY = y + used
    tracks.forEach((t, i) => {
      const ry = rowsY + i
      if (ry < viewTop || ry >= p.clip.y1) return
      const rid = `row:${key}:${i}`
      const current = this.player.current === t.id
      const sel = this.selected === t.id
      const hv = this.hoverGroup === rid && !this.dragging
      const dropHere = this.dragging && this.hoverId === rid && playlist && !this.sort
      const bg = sel ? C.sel : hv ? C.hover : C.panel
      p.fill(r.x + 1, ry, r.w - 2, 1, bg)
      if (dropHere) p.cell(r.x + 1, ry, "▶", C.accent, bg)
      const pid = rid + ":play"
      if (hv) p.text(current && this.player.playing ? ICON.pause : ICON.play, x0 + 1, ry, this.hov(pid) ? C.accent : C.text, bg)
      else if (current && this.player.playing) {
        const f = Math.floor(this.player.t)
        const bars = "▂▄▆█▅▃"
        p.text(bars[f % 6]! + bars[(f + 2) % 6]! + bars[(f + 4) % 6]!, x0, ry, C.accent, bg)
      } else {
        const n = String(i + 1)
        p.text(n, x0 + 3 - n.length, ry, current ? C.accent : C.faint, bg)
      }
      const art = this.art(t, 2)
      p.image(art.px, 2, 2, x0 + numW, ry)
      const lit = hv || sel
      p.text(t.title, xTitle, ry, current ? C.accent : C.text, bg, titleW - 2, current ? 1 : 0)
      if (showArtist) p.text(t.artist, xArtist, ry, lit ? C.text : C.dim, bg, artistW - 2)
      if (showAlbum) p.text(t.album, xAlbum, ry, lit ? C.text : C.dim, bg, albumW - 2)
      if (showDate) p.text(fmtDate(t.added), xDate, ry, C.faint, bg, dateW - 1)
      const hid = rid + ":heart"
      if (t.liked || hv) p.text(t.liked ? ICON.heart : ICON.heartOutline, xHeart, ry, t.liked ? C.accent : this.hov(hid) ? C.text : C.dim, bg)
      p.text(fmtTime(t.duration).padStart(5), xDur, ry, C.dim, bg)
      this.reg({
        x: r.x + 1, y: ry, w: r.w - 2, h: 1, id: rid,
        click: () => ((this.selected = t.id), this.refresh()),
        dbl: () => this.player.playList(ids, i, playKey),
        menu: (e) => ((this.selected = t.id), this.trackMenu(t, e, ids, i, playlist)),
        dragItem: { ids: [t.id], label: t.title, from: playlist ? { kind: "playlist", id: playlist.id, index: playlist.tracks.indexOf(t.id) } : undefined },
        drop: playlist && !this.sort
          ? (pl) => {
              const from = pl.from
              if (from?.kind === "playlist" && from.id === playlist.id) this.lib.moveInPlaylist(playlist, from.index, playlist.tracks.indexOf(t.id))
              else this.addTo(playlist, pl.ids)
            }
          : undefined,
      })
      this.reg({ x: x0, y: ry, w: 3, h: 1, id: pid, group: rid, click: () => (current ? this.player.toggle() : this.player.playList(ids, i, playKey)), tip: current && this.player.playing ? "Pause" : `Play ${t.title}` })
      this.reg({ x: xHeart - 1, y: ry, w: 3, h: 1, id: hid, group: rid, click: () => this.lib.toggleLike(t.id), tip: t.liked ? "Remove from Liked Songs" : "Save to Liked Songs" })
    })
    used += tracks.length
    // Sticky column header once the real one scrolls away
    if (header && y < viewTop && rowsY + tracks.length > viewTop + 2) colHeader(viewTop)
    return used + 1
  }

  private panelBox(r: Rect, label: string) {
    const p = this.p
    p.box(r.x, r.y, r.w, r.h, { label })
    this.iconBtn("panel-close", ICON.close, r.x + r.w - 3, r.y, false, () => ((this.panel = "none"), this.refresh()), "Close")
  }

  /** Compact one-row song line for side panels. */
  private songLine(t: Track, x: number, y: number, w: number, id: string, opts: { play: () => void; current?: boolean; menu?: (e: Ptr) => void; drag?: DragPayload; drop?: (pl: DragPayload) => void }) {
    const p = this.p
    const hv = this.hoverGroup === id && !this.dragging
    const dropHere = this.dragging && this.hoverId === id && opts.drop
    const bg = hv ? C.hover : C.panel
    p.fill(x - 1, y, w + 2, 1, bg)
    if (dropHere) p.cell(x - 1, y, "▶", C.accent, bg)
    p.image(this.art(t, 2).px, 2, 2, x, y)
    const dur = fmtTime(t.duration)
    const room = w - 4 - dur.length - 1
    const tw = p.text(t.title, x + 3, y, opts.current ? C.accent : C.text, bg, room, opts.current ? 1 : 0)
    if (room - tw > 4) p.text(" · " + t.artist, x + 3 + tw, y, C.dim, bg, room - tw)
    p.text(dur, x + w - dur.length, y, C.faint, bg)
    if (y >= p.clip.y0 && y < p.clip.y1) this.reg({ x: x - 1, y, w: w + 2, h: 1, id, dbl: opts.play, menu: opts.menu, dragItem: opts.drag, drop: opts.drop })
  }

  private drawNow(r: Rect) {
    const p = this.p
    this.panelBox(r, "~/now-playing")
    const t = this.player.track
    const x0 = r.x + 2, W = r.w - 4
    if (!t) {
      p.text("Nothing playing.", x0, r.y + 2, C.dim, C.panel, W)
      p.text("Double-click a song to start.", x0, r.y + 3, C.faint, C.panel, W)
      return
    }
    const size = Math.max(4, Math.min(W, (r.h - 9) * 2) & ~1)
    const art = this.art(t, size)
    p.image(art.px, size, size, x0 + Math.floor((W - size) / 2), r.y + 2)
    this.reg({ x: x0 + Math.floor((W - size) / 2), y: r.y + 2, w: size, h: size / 2, id: "now-art", click: () => this.setFull(true), tip: "Full screen" })
    let y = r.y + 2 + size / 2 + 1
    p.text(t.title, x0, y, C.text, C.panel, W - 3, 1)
    p.text(t.artist, x0, y + 1, C.dim, C.panel, W)
    this.iconBtn("now-heart", t.liked ? ICON.heart : ICON.heartOutline, x0 + W - 1, y, !!t.liked, () => this.lib.toggleLike(t.id), t.liked ? "Remove from Liked Songs" : "Save to Liked Songs")
    y += 3
    const next = [...this.player.userQueue, ...this.player.upNext(10)]
    if (!next.length || y + 2 >= r.y + r.h - 1) return
    this.section("Next up", x0, y, W - 12)
    const oq = "open queue"
    p.text(oq, x0 + W - oq.length, y, this.hov("now-openq") ? C.accent : C.dim, C.panel)
    this.reg({ x: x0 + W - oq.length - 1, y, w: oq.length + 2, h: 1, id: "now-openq", click: () => ((this.panel = "queue"), (this.panelForced = true), this.refresh()) })
    y += 1
    p.setClip(r.x + 1, y, r.w - 2, r.y + r.h - 1 - y)
    const nq = this.player.userQueue.length
    next.forEach((id, k) => {
      const nt = this.lib.tracks.get(id)
      if (!nt || y + k >= r.y + r.h - 1) return
      this.songLine(nt, x0, y + k, W, "now-next:" + k, { play: () => (k < nq ? this.player.jumpQueue(k) : this.player.jumpNext(k - nq)) })
    })
    p.reset()
  }

  private drawQueue(r: Rect, closable = true) {
    const p = this.p
    if (closable) this.panelBox(r, "~/queue")
    else p.box(r.x, r.y, r.w, r.h, { label: "~/queue" })
    const x0 = r.x + 2, W = r.w - 4
    const top = r.y + 1, h = r.h - 2
    this.reg({
      x: r.x, y: top, w: r.w, h, id: "queue", block: true,
      scroll: (d) => ((this.scroll.panel = Math.max(0, Math.min(this.maxScroll.panel, this.scroll.panel + d * 3))), this.refresh()),
      drop: (pl) => { if (pl.from?.kind !== "queue") for (const id of pl.ids) this.player.addToQueue(id) },
    })
    const cur = this.player.track
    if (!cur) {
      p.text("The queue is empty.", x0, top + 1, C.dim, C.panel, W)
      return
    }
    p.setClip(r.x + 1, top, r.w - 2, h)
    let y = top + 1 - this.scroll.panel
    this.section("Now playing", x0, y, W)
    this.songLine(cur, x0, y + 1, W, "q-now", { play: () => this.player.toggle(), current: true })
    y += 3
    if (this.player.userQueue.length) {
      this.section("Next in queue", x0, y, W - 8)
      p.text("clear", x0 + W - 5, y, this.hov("q-clear") ? C.accent : C.dim, C.panel)
      this.reg({ x: x0 + W - 6, y, w: 7, h: 1, id: "q-clear", click: () => ((this.player.userQueue = []), this.refresh()) })
      y += 1
      this.player.userQueue.forEach((id, i) => {
        const t = this.lib.tracks.get(id)
        if (!t) return
        this.songLine(t, x0, y++, W, "q-user:" + i, {
          play: () => this.player.jumpQueue(i),
          menu: (e) => this.openMenu(e, [
            { label: "Play now", act: () => this.player.jumpQueue(i) },
            { label: "Remove from queue", danger: true, act: () => this.player.removeFromQueue(i) },
          ]),
          drag: { ids: [id], label: t.title, from: { kind: "queue", index: i } },
          drop: (pl) => (pl.from?.kind === "queue" ? this.player.moveInQueue(pl.from.index, i) : pl.ids.forEach((x) => this.player.playNext(x))),
        })
      })
      y += 1
    }
    const up = this.player.upNext(100)
    if (up.length) {
      this.section("Next from: " + this.ctxName(this.player.ctx), x0, y, W)
      y += 1
      up.forEach((id, k) => {
        const t = this.lib.tracks.get(id)
        if (!t) return
        this.songLine(t, x0, y++, W, "q-next:" + k, {
          play: () => this.player.jumpNext(k),
          menu: (e) => this.openMenu(e, [
            { label: "Play now", act: () => this.player.jumpNext(k) },
            { label: "Play next", act: () => this.player.playNext(id) },
          ]),
          drag: { ids: [id], label: t.title },
        })
      })
    }
    p.reset()
    this.maxScroll.panel = Math.max(0, y + this.scroll.panel - top - h + 1)
    this.scrollbar(r.x + r.w - 1, top, h, this.scroll.panel, this.maxScroll.panel)
  }

  private drawBar(r: Rect) {
    const p = this.p
    const pl = this.player
    const t = pl.track
    p.box(r.x, r.y, r.w, r.h, { label: "~/playing" })
    const cy = r.y + 1, py = r.y + 2
    const leftW = Math.floor(r.w * 0.3)
    if (t) {
      p.image(this.art(t, 4).px, 4, 4, 2, cy)
      const tw = leftW - 12
      const w = p.text(t.title, 7, cy, C.text, C.panel, tw, 1)
      p.text(t.artist, 7, py, C.dim, C.panel, tw)
      this.iconBtn("bar-heart", t.liked ? ICON.heart : ICON.heartOutline, 7 + w + 2, cy, !!t.liked, () => this.lib.toggleLike(t.id), t.liked ? "Remove from Liked Songs" : "Save to Liked Songs")
      this.reg({ x: 2, y: cy, w: 4, h: 2, id: "bar-art", click: () => this.setFull(true), tip: "Full screen" })
    } else p.text("nothing playing", 3, cy, C.faint, C.panel)

    const cx = Math.floor(r.w / 2)
    this.controls(cx, cy)
    const barW = Math.min(80, Math.max(16, Math.floor(r.w * 0.36)))
    this.progress(cx - Math.floor(barW / 2), py, barW)

    // Right side
    const vw = Math.min(14, Math.max(6, Math.floor(r.w * 0.07)))
    const vx = r.w - 3 - vw
    const vid = "bar-vol"
    this.lineBar(vx, cy, vw, pl.muted ? 0 : pl.volume, this.hov(vid))
    const vf = (e: Ptr) => Math.max(0, Math.min(1, (e.x - vx + 1) / vw))
    this.reg({ x: vx - 1, y: cy, w: vw + 2, h: 1, id: vid, click: (e) => pl.setVolume(vf(e)), drag: (e) => pl.setVolume(vf(e)), scroll: (d) => pl.setVolume(pl.volume - d * 0.05), tip: `Volume ${Math.round(pl.volume * 100)}%` })
    const vol = pl.muted || pl.volume === 0 ? ICON.volOff : pl.volume < 0.35 ? ICON.volLow : pl.volume < 0.7 ? ICON.volMid : ICON.volHigh
    this.iconBtn("bar-mute", vol, vx - 3, cy, false, () => pl.toggleMute(), pl.muted ? "Unmute" : "Mute")
    const qOn = this.panel === "queue", nOn = this.panel === "now"
    this.iconBtn("bar-queue", ICON.queue, vx - 7, cy, qOn, () => ((this.panel = qOn ? "none" : "queue"), (this.panelForced = !qOn), this.refresh()), "Queue")
    this.iconBtn("bar-full", ICON.fullscreen, vx - 15, cy, false, () => this.setFull(true), "Full screen (f)")
    this.iconBtn("bar-now", ICON.nowPlaying, vx - 11, cy, nOn, () => ((this.panel = nOn ? "none" : "now"), (this.panelForced = !nOn), this.refresh()), "Now playing view")
    p.text(`vol ${String(Math.round((pl.muted ? 0 : pl.volume) * 100)).padStart(3)}%`, vx + vw - 8, py, C.faint, C.panel)
  }

  /** Background color of a cell: the blurred backdrop in full screen, else the panel color. */
  private bgAt(x: number, y: number): RGBA {
    const g = this.cellBg
    if (!g) return col(C.panel)
    return g[y * this.p.w + x] ?? col(C.panel)
  }

  /** Text that sits on whatever is behind it (the backdrop in full screen). Returns width drawn. */
  private txt(s: string, x: number, y: number, fg: string | RGBA, max = 9999, attrs = 0): number {
    const p = this.p
    if (!this.cellBg) return p.text(s, x, y, fg, C.panel, max, attrs)
    const t = fit(s, Math.min(max, p.w - x))
    const fgc = typeof fg === "string" ? col(fg) : fg
    let cx = x
    for (const { segment } of SEG.segment(t)) {
      const w = Bun.stringWidth(segment)
      if (w === 0) continue
      if (p.inside(cx, y)) p.b.drawText(segment, cx, y, fgc, this.bgAt(cx, y), attrs)
      // Nerd Font icons only draw full size when a blank cell follows them.
      const cp = segment.codePointAt(0)!
      if (cp >= 0xe000 && (cp < 0xf900 || cp >= 0xf0000) && p.inside(cx + 1, y)) p.b.setCell(cx + 1, y, " ", fgc, this.bgAt(cx + 1, y))
      cx += w
    }
    return cx - x
  }

  /** Transport row: shuffle, previous, play/pause, next, repeat, centered on cx. */
  private controls(cx: number, cy: number) {
    const p = this.p
    const pl = this.player
    const t = pl.track
    const dim = t ? C.dim : C.faint
    const ctl = (id: string, icon: string, x: number, on: boolean, act: () => void, tip: string) => {
      this.txt(icon, x, cy, on ? C.accent : this.hov(id) ? C.text : this.cellBg ? "#c8c8c8" : dim)
      this.reg({ x: x - 1, y: cy, w: 3, h: 1, id, click: act, tip })
    }
    ctl("ctl-shuffle", ICON.shuffle, cx - 11, pl.shuffle, () => pl.toggleShuffle(), pl.shuffle ? "Disable shuffle" : "Enable shuffle")
    ctl("ctl-prev", ICON.prev, cx - 6, false, () => pl.prev(), "Previous")
    const playId = "ctl-play"
    const pb = !t ? C.faint : this.hov(playId) ? C.accentHi : C.accent
    p.fill(cx - 2, cy, 5, 1, pb)
    p.text(pl.playing ? ICON.pause : ICON.play, cx, cy, C.ink, pb)
    this.reg({ x: cx - 2, y: cy, w: 5, h: 1, id: playId, click: () => pl.toggle(), tip: pl.playing ? "Pause (space)" : "Play (space)" })
    ctl("ctl-next", ICON.next, cx + 5, false, () => pl.next(), "Next")
    const rp = pl.repeat
    ctl("ctl-repeat", rp === "one" ? ICON.repeatOnce : ICON.repeat, cx + 10, rp !== "off", () => pl.cycleRepeat(),
      rp === "off" ? "Enable repeat" : rp === "all" ? "Enable repeat one" : "Disable repeat")
  }

  /** Seek bar with times on both sides. Click or drag to seek. */
  private progress(bx: number, py: number, barW: number) {
    const pl = this.player
    const t = pl.track
    const dur = pl.dur || t?.duration || 0
    const shownT = this.seekPreview != null ? this.seekPreview * dur : pl.t
    const frac = dur ? Math.min(1, shownT / dur) : 0
    const timeFg = this.cellBg ? "#bdbdbd" : C.dim
    this.txt(fmtTime(shownT).padStart(7), bx - 9, py, this.seekPreview != null ? C.accent : timeFg)
    this.txt(fmtTime(dur), bx + barW + 2, py, timeFg)
    if (!this.cellBg) {
      this.txt("[", bx - 1, py, C.faint)
      this.txt("]", bx + barW, py, C.faint)
    }
    const sid = "seek"
    this.lineBar(bx, py, barW, frac, this.hov(sid) || this.seekPreview != null)
    const toFrac = (e: Ptr) => Math.max(0, Math.min(1, (e.x - bx + 0.5) / barW))
    if (t)
      this.reg({
        x: bx - 1, y: py, w: barW + 2, h: 1, id: sid,
        click: (e) => ((this.seekPreview = toFrac(e)), this.refresh()),
        drag: (e) => ((this.seekPreview = toFrac(e)), this.refresh()),
        release: () => {
          if (this.seekPreview != null) pl.seek(this.seekPreview * dur)
          this.seekPreview = null
          this.refresh()
        },
      })
  }

  setFull(on: boolean) {
    this.full = on
    this.menu = null
    this.searchFocused = false
    this.refresh()
  }

  // Backdrop animation: one slow turn every 2 minutes, 5 fps, only in full screen while playing.
  private cellBg: RGBA[] | null = null
  private bgAngle = 0
  private bgTimer: ReturnType<typeof setInterval> | undefined
  private bgSrc: { key: string; n: number; px: Float32Array } | null = null
  private bgBuf = new Uint8Array(0)
  private flowScroll = 0
  private flowFor = ""

  private syncAnim() {
    const want = this.full && this.player.playing && !!this.player.track
    if (want && !this.bgTimer) {
      this.bgTimer = setInterval(() => {
        this.bgAngle = (this.bgAngle + (Math.PI * 2) / (120 * 5)) % (Math.PI * 2)
        this.requestRender()
      }, 1000 / 5)
    } else if (!want && this.bgTimer) {
      clearInterval(this.bgTimer)
      this.bgTimer = undefined
    }
  }

  /** Paints the cover, hugely scaled, blurred, darkened and rotated, behind the full-screen view. */
  private drawBackdrop(W: number, H: number, t: Track) {
    const p = this.p
    const key = t.id + (rawLoaded(t.id) ? ":art" : "")
    if (this.bgSrc?.key !== key) this.bgSrc = { key, n: 8, px: blurSource(trackRaw(t.id, t.album || t.title), 8) }
    const { n, px } = this.bgSrc
    const cells: RGBA[] = new Array(W * H)
    const PH = H * 2
    const cx = W / 2, cy = PH / 2
    const R = Math.hypot(W, PH) * 1.05
    const cos = Math.cos(this.bgAngle), sin = Math.sin(this.bgAngle)
    const maxD2 = cx * cx + cy * cy
    const lim = n - 1.001, sc = (n - 1) / R
    // Sample every pixel into a flat buffer (no per-pixel allocations).
    const buf = this.bgBuf.length === W * PH * 3 ? this.bgBuf : (this.bgBuf = new Uint8Array(W * PH * 3))
    for (let y = 0; y < PH; y++) {
      const dy = y + 0.5 - cy
      for (let x = 0; x < W; x++) {
        const dx = x + 0.5 - cx
        let u = (dx * cos + dy * sin) * sc + (n - 1) / 2
        let v = (-dx * sin + dy * cos) * sc + (n - 1) / 2
        u = u < 0 ? 0 : u > lim ? lim : u
        v = v < 0 ? 0 : v > lim ? lim : v
        const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0
        const i00 = (y0 * n + x0) * 3, i01 = i00 + n * 3
        const k = 0.4 * (1 - (0.45 * (dx * dx + dy * dy)) / maxD2)
        const w00 = (1 - fx) * (1 - fy) * k, w10 = fx * (1 - fy) * k, w01 = (1 - fx) * fy * k, w11 = fx * fy * k
        const o = (y * W + x) * 3
        for (let c = 0; c < 3; c++) {
          const val = px[i00 + c]! * w00 + px[i00 + 3 + c]! * w10 + px[i01 + c]! * w01 + px[i01 + 3 + c]! * w11
          buf[o + c] = Math.round(val / 3) * 3
        }
      }
    }
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const a = (y * 2 * W + x) * 3, b = a + W * 3
        p.px2(x, y, rgb(buf[a]!, buf[a + 1]!, buf[a + 2]!), rgb(buf[b]!, buf[b + 1]!, buf[b + 2]!))
        cells[y * W + x] = rgb((buf[a]! + buf[b]!) >> 1, (buf[a + 1]! + buf[b + 1]!) >> 1, (buf[a + 2]! + buf[b + 2]!) >> 1)
      }
    this.cellBg = cells
  }

  /** Full-screen now playing over an animated backdrop: cover and controls left, the queue flowing on the right. */
  private drawFull(W: number, H: number) {
    const p = this.p
    const t = this.player.track
    if (t) this.drawBackdrop(W, H, t)
    else p.fill(0, 0, W, H, C.bg)
    // Header: tag left, exit right
    p.text(" ~/now-playing ", 2, 0, C.ink, C.accent, 99, 1)
    const eh = this.hov("full-exit")
    // Mirrors the left tag: same block style, same 2-cell inset from the edge.
    const exitLabel = " " + ICON.close + "  esc "
    const exW = strWidth(exitLabel)
    const exX = W - 2 - exW
    p.text(exitLabel, exX, 0, C.ink, eh ? C.accentHi : C.accent, 99, 1)
    this.reg({ x: exX, y: 0, w: exW, h: 1, id: "full-exit", click: () => this.setFull(false), tip: "Exit full screen (esc)" })
    if (!t) {
      this.txt("Nothing playing.", Math.floor(W / 2) - 8, Math.floor(H / 2) - 1, C.dim)
      this.txt("Double-click a song to start.", Math.floor(W / 2) - 14, Math.floor(H / 2), C.faint)
      this.cellBg = null
      return
    }
    const qW = W >= 110 ? Math.floor(W * 0.4) : 0
    const leftW = W - qW
    const cx = Math.floor(leftW / 2) + (qW ? 2 : 0)

    // Cover, controls
    const size = Math.max(8, Math.min(leftW - 12, (H - 13) * 2, 96) & ~1)
    const top = Math.max(2, Math.floor((H - (size / 2 + 8)) / 2))
    const ax = cx - Math.floor(size / 2)
    p.image(this.art(t, size).px, size, size, ax, top)
    let y = top + size / 2 + 1
    const colW = Math.max(size, 40)
    const centered = (s: string, yy: number, fg: string, attrs = 0) => {
      const w = Math.min(strWidth(s), colW)
      this.txt(s, cx - Math.floor(w / 2), yy, fg, colW, attrs)
      return cx - Math.floor(w / 2) + w
    }
    const end = centered(t.title, y, "#ffffff", 1)
    centered(t.artist + (t.album ? "  ·  " + t.album : ""), y + 1, "#bdbdbd")
    this.iconBtn("full-heart", t.liked ? ICON.heart : ICON.heartOutline, end + 2, y, !!t.liked, () => this.lib.toggleLike(t.id), t.liked ? "Remove from Liked Songs" : "Save to Liked Songs")
    y += 3
    this.controls(cx, y)
    const barW = Math.max(20, Math.min(size, leftW - 24))
    this.progress(cx - Math.floor(barW / 2), y + 2, barW)

    if (qW) this.drawFlow(leftW + 2, qW - 6, H)
    this.cellBg = null
  }

  /**
   * The whole play order as one flowing list: earlier songs above (small, greyer with distance),
   * the current song big in the middle, then the queue and the rest of the playlist fading below.
   * Scrolls with the wheel; snaps back to the current song when it changes.
   */
  private drawFlow(x0: number, w: number, H: number) {
    const p = this.p
    const pl = this.player
    const cur = pl.track!
    if (this.flowFor !== cur.id) (this.flowFor = cur.id), (this.flowScroll = 0)
    const top = 2, bottom = H - 1
    const anchor = Math.max(top + 6, Math.floor(H * 0.32))
    const fadeArt = (art: Art, amt: number, dark: number) =>
      art.px.map((c) => {
        const g = (c.r + c.g + c.b) / 3
        const m = (v: number) => Math.round((v + (g - v) * amt) * 255 * dark)
        return rgb(m(c.r), m(c.g), m(c.b))
      })
    const gray = (d: number, base: number, step: number, min: number) => {
      const v = Math.max(min, base - d * step)
      return toHex(v, v, v)
    }

    // Layout in virtual rows: earlier songs (1 row each, stride 2), current (4 rows), upcoming (2 rows, stride 3).
    const prevIds = pl.order.slice(0, Math.max(0, pl.pos)).map((i) => pl.ids[i]!)
    const nq = pl.userQueue.length
    const nextIds = [...pl.userQueue, ...pl.upNext(100000)]
    const prevH = prevIds.length * 2
    const curRow = prevH + (prevIds.length ? 1 : 0)
    const nextStart = curRow + 6 + (nextIds.length ? 2 : 0)
    const total = nextStart + nextIds.length * 3
    // Scroll so the current song sits at the anchor row, offset by the wheel.
    const minS = -(anchor - top), maxS = Math.max(minS, total - (bottom - top) - (anchor - top))
    this.flowScroll = Math.max(minS - curRow, Math.min(maxS - curRow, this.flowScroll))
    const off = anchor - curRow - this.flowScroll
    const vis = (y: number, h: number) => y + h > top && y < bottom
    p.setClip(x0 - 1, top, w + 2, bottom - top)
    this.reg({
      x: x0 - 1, y: top, w: w + 2, h: bottom - top, id: "flow", block: true,
      scroll: (d) => ((this.flowScroll += d * 3), this.refresh()),
    })

    // Earlier songs
    prevIds.forEach((id, i) => {
      const y = off + i * 2
      if (!vis(y, 1)) return
      const t = this.lib.tracks.get(id)
      if (!t) return
      const d = prevIds.length - i // distance from current
      const rid = "flow-prev:" + i
      const hv = this.hov(rid)
      p.image(fadeArt(this.art(t, 2), 0.85, hv ? 0.8 : Math.max(0.25, 0.5 - d * 0.04)), 2, 2, x0, y)
      const tw = this.txt(t.title, x0 + 3, y, hv ? "#e0e0e0" : gray(d, 0x78, 6, 0x3a), w - 10)
      this.txt("  " + t.artist, x0 + 3 + tw, y, hv ? "#a8a8a8" : gray(d, 0x56, 5, 0x30), w - 10 - tw)
      this.txt(fmtTime(t.duration), x0 + w - 5, y, gray(d, 0x56, 5, 0x30))
      if (y >= top) this.reg({ x: x0 - 1, y, w: w + 2, h: 1, id: rid, click: () => pl.jumpOrder(i), tip: "Play again" })
    })

    // Current
    const cy = off + curRow
    if (vis(cy, 4)) {
      p.image(this.art(cur, 8).px, 8, 8, x0, cy)
      const lab = pl.playing ? "now playing" : "paused"
      const lw = this.txt(lab, x0 + 10, cy, C.accent, w - 10, 1)
      if (pl.playing) {
        const f = Math.floor(pl.t)
        const bars = "▂▄▆█▅▃"
        this.txt(bars[f % 6]! + bars[(f + 2) % 6]! + bars[(f + 4) % 6]!, x0 + 11 + lw, cy, C.accent)
      }
      this.txt(cur.title, x0 + 10, cy + 1, "#ffffff", w - 10, 1)
      this.txt(cur.artist, x0 + 10, cy + 2, "#cfcfcf", w - 10)
      if (cur.album) this.txt(cur.album, x0 + 10, cy + 3, "#8a8a8a", w - 10)
      this.reg({ x: x0 - 1, y: Math.max(cy, top), w: w + 2, h: 4, id: "flow-cur", click: () => pl.toggle(), tip: pl.playing ? "Pause" : "Play" })
    }

    // Upcoming
    if (nextIds.length) {
      const ly = off + nextStart - 2
      if (vis(ly, 1)) this.txt(nq ? `next in queue · then ${this.ctxName(pl.ctx)}` : "up next · " + this.ctxName(pl.ctx), x0, ly, "#7a7a7a", w)
    }
    nextIds.forEach((id, k) => {
      const y = off + nextStart + k * 3
      if (!vis(y, 2)) return
      const nt = this.lib.tracks.get(id)
      if (!nt) return
      const rid = "flow:" + k
      const hv = this.hoverGroup === rid
      const g = hv ? "#ffffff" : gray(k, 0xd8, 0x14, 0x5a)
      const fade = hv ? 0 : Math.min(0.8, 0.2 + k * 0.08)
      const dark = hv ? 1 : Math.max(0.45, 0.92 - k * 0.06)
      p.image(fadeArt(this.art(nt, 4), fade, dark), 4, 4, x0, y)
      this.txt(nt.title, x0 + 6, y, g, w - 12, k === 0 || hv ? 1 : 0)
      this.txt(nt.artist, x0 + 6, y + 1, hv ? "#bdbdbd" : gray(k + 2, 0xd8, 0x14, 0x48), w - 12)
      this.txt(fmtTime(nt.duration), x0 + w - 5, y, gray(k + 2, 0xd8, 0x14, 0x48))
      const vy = Math.max(y, top)
      this.reg({
        x: x0 - 1, y: vy, w: w + 2, h: Math.min(y + 2, bottom) - vy, id: rid,
        click: () => (k < nq ? pl.jumpQueue(k) : pl.jumpNext(k - nq)),
        menu: k < nq ? (e) => this.openMenu(e, [{ label: "Remove from queue", danger: true, act: () => pl.removeFromQueue(k) }]) : undefined,
        tip: "Play now",
      })
    })
    p.reset()
  }

  /** Thin line meter: heavy accent line for the filled part, light line for the rest. */
  private lineBar(x: number, y: number, w: number, frac: number, hot: boolean) {
    const filled = Math.round(frac * w)
    const rest = this.cellBg ? "#5a5a5a" : C.track
    for (let i = 0; i < w; i++) this.txt(i < filled ? "━" : "─", x + i, y, i < filled ? (hot ? C.accentHi : C.accent) : rest)
    if (hot) this.txt("┃", x + Math.min(w - 1, Math.max(0, filled - 1)), y, C.accentHi)
  }

  private drawToast(W: number, H: number) {
    const p = this.p
    let text = "", label = "~/info", frac = -1
    if (this.importing) {
      const im = this.importing
      label = "~/import"
      text = im.total ? `importing into ${im.name}  ${im.done}/${im.total}` : "scanning folder…"
      if (im.total) frac = im.done / im.total
    } else if (this.player.error) {
      label = "~/error"
      text = this.player.error
    } else if (this.toast && Date.now() < this.toast.until) text = this.toast.text
    if (!text) return
    const w = Math.min(W - 4, Math.max(30, strWidth(text) + 6))
    const h = frac >= 0 ? 4 : 3
    const x = W - w - 2, y = H - BAR - h - 1
    p.box(x, y, w, h, { label, border: C.borderHi, bg: C.menu, tag: label === "~/error" ? C.red : C.accent })
    p.text(text, x + 2, y + 1, C.text, C.menu, w - 4)
    if (frac >= 0) for (let i = 0; i < w - 4; i++) p.cell(x + 2 + i, y + 2, i < frac * (w - 4) ? "━" : "─", i < frac * (w - 4) ? C.accent : C.track, C.menu)
  }

  private drawMenu(m: Menu) {
    const p = this.p
    const W = p.w, H = p.h
    this.reg({ x: 0, y: 0, w: W, h: H, id: "menu-bg", block: true, click: () => ((this.menu = null), this.refresh()), menu: () => ((this.menu = null), this.refresh()) })
    const box = (items: MenuItem[], x: number, y: number, depth: number): Rect => {
      const w = Math.min(36, Math.max(...items.map((i) => strWidth(i.label))) + 7)
      const h = items.length + 2
      x = Math.max(0, Math.min(x, W - w - 1))
      y = Math.max(0, Math.min(y, H - h))
      p.box(x, y, w, h, { border: C.borderHi, bg: C.menu })
      items.forEach((it, i) => {
        const id = `menu:${depth}:${i}`
        const hv = this.hoverId === id || (depth === 0 && m.sub === i)
        const bg = hv ? (it.danger ? C.red : C.accent) : C.menu
        const fg = hv ? C.ink : it.danger ? C.red : C.text
        p.fill(x + 1, y + 1 + i, w - 2, 1, bg)
        p.text(it.label, x + 2, y + 1 + i, fg, bg, w - 5)
        if (it.sub) p.text("›", x + w - 3, y + 1 + i, hv ? C.ink : C.dim, bg)
        this.reg({
          x: x + 1, y: y + 1 + i, w: w - 2, h: 1, id,
          click: () => {
            if (it.sub) return ((m.sub = i), this.refresh())
            this.menu = null
            it.act?.()
            this.refresh()
          },
        })
      })
      return { x, y, w, h }
    }
    const b = box(m.items, m.x, m.y, 0)
    const hovered = m.items.findIndex((_, i) => this.hoverId === `menu:0:${i}`)
    if (hovered >= 0) m.sub = m.items[hovered]!.sub ? hovered : undefined
    if (m.sub != null && m.items[m.sub]?.sub) {
      const sx = b.x + b.w - 1
      box(m.items[m.sub]!.sub!, sx + 36 > W ? b.x - 30 : sx, b.y + m.sub, 1)
    }
  }

  private drawModal(m: Modal, W: number, H: number) {
    const p = this.p
    this.reg({ x: 0, y: 0, w: W, h: H, id: "modal-bg", block: true })
    const w = Math.min(56, W - 4), h = 8
    const x = Math.floor((W - w) / 2), y = Math.floor((H - h) / 2)
    const danger = m.kind === "confirm"
    p.box(x, y, w, h, { label: danger ? "~/confirm" : "~/rename", border: C.borderHi, bg: C.menu, tag: danger ? C.red : C.accent })
    p.text(m.title, x + 2, y + 1, C.text, C.menu, w - 4, 1)
    if (m.kind === "rename") {
      p.fill(x + 2, y + 3, w - 4, 1, C.raised)
      const tw = p.text(fit(m.value, w - 7), x + 3, y + 3, C.text, C.raised, w - 6)
      p.cell(x + 3 + tw, y + 3, "▏", C.accent, C.raised)
    } else {
      let line = "", ly = y + 2
      for (const wd of m.body.split(" ")) {
        if (strWidth(line + " " + wd) > w - 4) (p.text(line.trim(), x + 2, ly++, C.dim, C.menu), (line = ""))
        line += " " + wd
      }
      p.text(line.trim(), x + 2, ly, C.dim, C.menu)
    }
    const okLabel = m.kind === "rename" ? "Save" : m.okLabel
    const by = y + h - 2
    const okW = strWidth(okLabel) + 2
    const ok = () => ((this.modal = null), m.kind === "rename" ? m.ok(m.value) : m.ok(), this.refresh())
    this.chip("modal-ok", okLabel, x + w - 2 - okW, by, ok, { danger })
    this.chip("modal-cancel", "Cancel", x + w - 4 - okW - 8, by, () => ((this.modal = null), this.refresh()), { quiet: true })
  }

  private drawTip() {
    if (!this.tipReady || this.menu || this.dragging || this.pressed) return
    const r = this.regions.findLast((g) => g.id === this.hoverId)
    if (!r?.tip) return
    const p = this.p
    const w = strWidth(r.tip) + 2
    const x = Math.max(0, Math.min(r.x + Math.floor(r.w / 2) - Math.floor(w / 2), p.w - w))
    let y = r.y >= p.h - BAR ? r.y - 1 : r.y + r.h
    if (y >= p.h) y = r.y - 1
    p.fill(x, y, w, 1, C.text)
    p.text(r.tip, x + 1, y, C.ink, C.text)
  }

  private drawDragGhost() {
    const d = this.dragging!
    const p = this.p
    const label = ICON.note + "  " + fit(d.payload.label, 30)
    const w = strWidth(label) + 2
    const x = Math.min(this.mouse.x + 2, p.w - w), y = Math.min(this.mouse.y + 1, p.h - 1)
    p.fill(x, y, w, 1, C.accent)
    p.text(label, x + 1, y, C.ink, C.accent)
  }
}
