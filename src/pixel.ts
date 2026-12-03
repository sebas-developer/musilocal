import { RGBA, type OptimizedBuffer } from "@opentui/core"

/** Theme: black and neutral greys. The accent is set from the playing song's cover (see setAccent). */
export const C = {
  bg: "#000000",
  panel: "#000000",
  raised: "#0b0b0b",
  hover: "#141414",
  sel: "#1c1c1c",
  border: "#3a3a3a",
  borderHi: "#5e5e5e",
  text: "#ededed",
  dim: "#8c8c8c",
  faint: "#4c4c4c",
  accent: "#e6e6e6",
  accentHi: "#ffffff",
  accentDim: "#7a7a7a",
  ink: "#000000",
  menu: "#090909",
  red: "#ff5f56",
  track: "#262626",
}

const NEUTRAL = "#e6e6e6"

export function toHex(r: number, g: number, b: number) {
  return "#" + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")
}

/** Sets the accent color (and the colors derived from it). Pass null for the neutral default. */
export function setAccent(hex: string | null) {
  const a = hex ?? NEUTRAL
  const [r, g, b] = hexToRgb(a)
  C.accent = a
  C.accentHi = toHex(r + (255 - r) * 0.35, g + (255 - g) * 0.35, b + (255 - b) * 0.35)
  C.accentDim = toHex(r * 0.55, g * 0.55, b * 0.55)
  C.sel = hex ? toHex(r * 0.16 + 10, g * 0.16 + 10, b * 0.16 + 10) : "#1c1c1c"
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [h * 60, s, l]
}

/**
 * Picks a cover's most prominent vivid color and tunes it to read well on black.
 * Returns null for greyscale covers.
 */
export function accentFrom(raw: Uint8Array): string | null {
  const bins = new Array<number>(36).fill(0)
  const sums: [number, number, number, number][] = Array.from({ length: 36 }, () => [0, 0, 0, 0])
  let total = 0
  for (let i = 0; i < raw.length; i += 3) {
    const [h, s, l] = rgbToHsl(raw[i]!, raw[i + 1]!, raw[i + 2]!)
    const w = s * (1 - Math.abs(l - 0.5) * 1.6)
    if (w <= 0.05) continue
    const k = Math.floor(h / 10) % 36
    bins[k] = bins[k]! + w
    const acc = sums[k]!
    acc[0] += raw[i]! * w; acc[1] += raw[i + 1]! * w; acc[2] += raw[i + 2]! * w; acc[3] += w
    total += w
  }
  if (total < (raw.length / 3) * 0.04) return null
  let best = 0, bestW = -1
  for (let k = 0; k < 36; k++) {
    const w = bins[(k + 35) % 36]! * 0.5 + bins[k]! + bins[(k + 1) % 36]! * 0.5
    if (w > bestW) (bestW = w), (best = k)
  }
  const acc = sums[best]!
  const [h, s] = rgbToHsl(acc[0]! / acc[3]!, acc[1]! / acc[3]!, acc[2]! / acc[3]!)
  const [r, g, b] = hsl(h, Math.max(0.55, Math.min(0.9, s)), 0.64)
  return toHex(r, g, b)
}

const colorCache = new Map<string, RGBA>()
export function col(hex: string): RGBA {
  let c = colorCache.get(hex)
  if (!c) colorCache.set(hex, (c = RGBA.fromHex(hex)))
  return c
}

const intCache = new Map<number, RGBA>()
export function rgb(r: number, g: number, b: number): RGBA {
  const k = (r << 16) | (g << 8) | b
  let c = intCache.get(k)
  if (!c) {
    if (intCache.size > 20000) intCache.clear()
    intCache.set(k, (c = RGBA.fromInts(r, g, b, 255)))
  }
  return c
}

export function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function mix(a: [number, number, number], b: [number, number, number], t: number): RGBA {
  return rgb(
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  )
}

const seg = new Intl.Segmenter()
export function strWidth(s: string) {
  return Bun.stringWidth(s)
}

/** Cuts text to fit `max` columns, adding an ellipsis when it had to cut. */
export function fit(s: string, max: number): string {
  if (max <= 0) return ""
  if (Bun.stringWidth(s) <= max) return s
  let out = ""
  let w = 0
  for (const { segment } of seg.segment(s)) {
    const sw = Bun.stringWidth(segment)
    if (w + sw > max - 1) break
    out += segment
    w += sw
  }
  return out + "…"
}

type Clip = { x0: number; y0: number; x1: number; y1: number }

/** Thin drawing layer over an OpenTUI buffer with clipping and half-block pixel helpers. */
export class Painter {
  clip: Clip = { x0: 0, y0: 0, x1: 0, y1: 0 }
  constructor(public b: OptimizedBuffer) {
    this.reset()
  }
  get w() {
    return this.b.width
  }
  get h() {
    return this.b.height
  }
  reset() {
    this.clip = { x0: 0, y0: 0, x1: this.b.width, y1: this.b.height }
  }
  setClip(x: number, y: number, w: number, h: number) {
    this.clip = { x0: Math.max(0, x), y0: Math.max(0, y), x1: Math.min(this.b.width, x + w), y1: Math.min(this.b.height, y + h) }
  }
  inside(x: number, y: number) {
    const c = this.clip
    return x >= c.x0 && x < c.x1 && y >= c.y0 && y < c.y1
  }
  fill(x: number, y: number, w: number, h: number, bg: string | RGBA) {
    const c = this.clip
    const x0 = Math.max(x, c.x0), y0 = Math.max(y, c.y0)
    const x1 = Math.min(x + w, c.x1), y1 = Math.min(y + h, c.y1)
    if (x1 <= x0 || y1 <= y0) return
    this.b.fillRect(x0, y0, x1 - x0, y1 - y0, typeof bg === "string" ? col(bg) : bg)
  }
  cell(x: number, y: number, ch: string, fg: string | RGBA, bg: string | RGBA) {
    if (!this.inside(x, y)) return
    this.b.setCell(x, y, ch, typeof fg === "string" ? col(fg) : fg, typeof bg === "string" ? col(bg) : bg)
  }
  /** Draws text cut to `max` columns. Returns the width drawn. */
  text(s: string, x: number, y: number, fg: string | RGBA, bg: string | RGBA, max = 9999, attrs = 0): number {
    if (y < this.clip.y0 || y >= this.clip.y1) return 0
    const room = Math.min(max, this.clip.x1 - x)
    if (x < this.clip.x0 || room <= 0) return 0
    const t = fit(s, room)
    if (!t) return 0
    this.b.drawText(t, x, y, typeof fg === "string" ? col(fg) : fg, typeof bg === "string" ? col(bg) : bg, attrs)
    return Bun.stringWidth(t)
  }
  /** One cell holding two vertical pixels. */
  px2(x: number, y: number, top: RGBA, bot: RGBA) {
    if (!this.inside(x, y)) return
    if (top === bot) this.b.setCell(x, y, " ", top, top)
    else this.b.setCell(x, y, "▀", top, bot)
  }
  /** Draws an image of RGBA pixels (w x h, h even) at cell (x, y). */
  image(px: RGBA[], w: number, h: number, x: number, y: number) {
    for (let cy = 0; cy < h / 2; cy++)
      for (let cx = 0; cx < w; cx++) this.px2(x + cx, y + cy, px[cy * 2 * w + cx]!, px[(cy * 2 + 1) * w + cx]!)
  }
  /** Box with straight single-line borders and an optional "~/label" tag on the top edge. */
  box(x: number, y: number, w: number, h: number, opts: { label?: string; border?: string; bg?: string; tag?: string } = {}) {
    const bc = opts.border ?? C.border, bg = opts.bg ?? C.panel
    this.fill(x, y, w, h, bg)
    for (let i = 1; i < w - 1; i++) {
      this.cell(x + i, y, "─", bc, bg)
      this.cell(x + i, y + h - 1, "─", bc, bg)
    }
    for (let j = 1; j < h - 1; j++) {
      this.cell(x, y + j, "│", bc, bg)
      this.cell(x + w - 1, y + j, "│", bc, bg)
    }
    this.cell(x, y, "┌", bc, bg)
    this.cell(x + w - 1, y, "┐", bc, bg)
    this.cell(x, y + h - 1, "└", bc, bg)
    this.cell(x + w - 1, y + h - 1, "┘", bc, bg)
    if (opts.label) this.text(` ${opts.label} `, x + 2, y, C.ink, opts.tag ?? C.accent, w - 4, 1)
  }
}

const g = (cp: number) => String.fromCodePoint(cp)

/**
 * Nerd Font icons need a terminal that ships the symbols (Ghostty, kitty, WezTerm) or a Nerd Font.
 * MUSILOCAL_ICONS=nerd|unicode overrides the guess.
 */
export const NERD = (() => {
  const v = process.env.MUSILOCAL_ICONS?.toLowerCase()
  if (v) return v !== "unicode"
  if (process.platform === "darwin") return true
  const tp = (process.env.TERM_PROGRAM ?? "").toLowerCase()
  return !!(process.env.KITTY_WINDOW_ID || process.env.GHOSTTY_RESOURCES_DIR || process.env.WEZTERM_EXECUTABLE || tp === "ghostty" || tp === "wezterm" || process.env.TERM?.includes("kitty"))
})()

const NERD_ICONS = {
  play: g(0xf040a), pause: g(0xf03e4), prev: g(0xf04ae), next: g(0xf04ad),
  shuffle: g(0xf049d), repeat: g(0xf0456), repeatOnce: g(0xf0458),
  heart: g(0xf02d1), heartOutline: g(0xf02d5), search: g(0xf0349), home: g(0xf02dc),
  queue: g(0xf0cb8), nowPlaying: g(0xf06fe), plus: g(0xf0415), close: g(0xf0156), dots: g(0xf01d8),
  note: g(0xf0387), clock: g(0xf0954), fullscreen: g(0xf0293), fullscreenExit: g(0xf0294),
  volHigh: g(0xf057e), volMid: g(0xf0580), volLow: g(0xf057f), volOff: g(0xf0581),
}

/** Plain Unicode fallbacks that common terminal fonts carry. */
const UNICODE_ICONS: typeof NERD_ICONS = {
  play: "▶", pause: "‖", prev: "|◀", next: "▶|",
  shuffle: "⇄", repeat: "↻", repeatOnce: "↺",
  heart: "♥", heartOutline: "♡", search: "⌕", home: "⌂",
  queue: "≡", nowPlaying: "▣", plus: "+", close: "×", dots: "…",
  note: "♪", clock: "◷", fullscreen: "⤢", fullscreenExit: "⤡",
  volHigh: "◢", volMid: "◢", volLow: "◢", volOff: "◇",
}

export const ICON = NERD ? NERD_ICONS : UNICODE_ICONS

// ---------- Cover art ----------

const SRC = 64
const rawCache = new Map<string, Uint8Array | null>()
const artCache = new Map<string, { px: RGBA[]; avg: [number, number, number] }>()

export async function loadRaw(id: string, path: string) {
  if (rawCache.has(id)) return rawCache.get(id)
  const f = Bun.file(path)
  const data = (await f.exists()) ? new Uint8Array(await f.arrayBuffer()) : null
  rawCache.set(id, data && data.length === SRC * SRC * 3 ? data : null)
  return rawCache.get(id)
}

export function rawLoaded(id: string) {
  return rawCache.has(id)
}

export function forgetArt(id: string) {
  rawCache.delete(id)
  for (const k of artCache.keys()) if (k.startsWith(id + ":")) artCache.delete(k)
}

function hash(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

function hsl(h: number, s: number, l: number): [number, number, number] {
  const f = (n: number) => {
    const k = (n + h / 30) % 12
    const a = s * Math.min(l, 1 - l)
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
  }
  return [f(0), f(8), f(4)]
}

/** A symmetric 8x8 pixel pattern for songs without cover art. */
function identicon(seed: string): Uint8Array {
  const h = hash(seed)
  const hue = h % 360
  const fg = hsl(hue, 0.7, 0.62), bg = hsl((hue + 200) % 360, 0.35, 0.18), fg2 = hsl((hue + 40) % 360, 0.75, 0.75)
  const out = new Uint8Array(SRC * SRC * 3)
  let bits = hash(seed + "#")
  const cells: number[] = []
  for (let i = 0; i < 32; i++) {
    cells.push(bits & 3)
    bits = bits >>> 2 || hash(seed + i)
  }
  for (let y = 0; y < SRC; y++)
    for (let x = 0; x < SRC; x++) {
      const gx = Math.floor((x / SRC) * 8), gy = Math.floor((y / SRC) * 8)
      const v = cells[gy * 4 + (gx < 4 ? gx : 7 - gx)]!
      const c = v === 0 || gx === 0 || gx === 7 || gy === 0 || gy === 7 ? bg : v === 3 ? fg2 : fg
      out.set(c, (y * SRC + x) * 3)
    }
  return out
}

function heartCover(): Uint8Array {
  const out = new Uint8Array(SRC * SRC * 3)
  const a: [number, number, number] = [72, 24, 196], b: [number, number, number] = [130, 190, 220]
  const heart = [".##.##.", "#######", "#######", ".#####.", "..###..", "...#..."]
  for (let y = 0; y < SRC; y++)
    for (let x = 0; x < SRC; x++) {
      const t = (x + (SRC - y)) / (SRC * 2)
      let c: [number, number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
      const hx = Math.floor(((x - SRC * 0.22) / (SRC * 0.56)) * 7), hy = Math.floor(((y - SRC * 0.27) / (SRC * 0.48)) * 6)
      if (heart[hy]?.[hx] === "#") c = [255, 255, 255]
      out.set(c.map(Math.round), (y * SRC + x) * 3)
    }
  return out
}
const HEART = heartCover()

export type Art = { px: RGBA[]; avg: [number, number, number] }

/** Box-filters 64x64 RGB down to `size` x `size` pixels and lightly posterizes for a pixel-art look. */
export function pixelate(key: string, raw: Uint8Array, size: number): Art {
  const ck = key + ":" + size
  const hit = artCache.get(ck)
  if (hit) return hit
  const px: RGBA[] = []
  let ar = 0, ag = 0, ab = 0
  const step = SRC / size
  const q = (v: number) => Math.round(Math.round((v / 255) * 15) * 17)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const sx0 = Math.floor(x * step), sx1 = Math.max(sx0 + 1, Math.floor((x + 1) * step))
      const sy0 = Math.floor(y * step), sy1 = Math.max(sy0 + 1, Math.floor((y + 1) * step))
      let r = 0, g = 0, b = 0, n = 0
      for (let yy = sy0; yy < sy1; yy++)
        for (let xx = sx0; xx < sx1; xx++) {
          const i = (yy * SRC + xx) * 3
          r += raw[i]!; g += raw[i + 1]!; b += raw[i + 2]!; n++
        }
      r /= n; g /= n; b /= n
      ar += r; ag += g; ab += b
      px.push(rgb(q(r), q(g), q(b)))
    }
  const N = size * size
  const art = { px, avg: [ar / N, ag / N, ab / N] as [number, number, number] }
  if (artCache.size > 600) artCache.clear()
  artCache.set(ck, art)
  return art
}

/** Averages a 64x64 cover down to n x n (float RGB), a cheap heavy blur once it's scaled back up. */
export function blurSource(raw: Uint8Array, n: number): Float32Array {
  const out = new Float32Array(n * n * 3)
  const step = SRC / n
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      let r = 0, g = 0, b = 0, k = 0
      for (let yy = Math.floor(y * step); yy < Math.floor((y + 1) * step); yy++)
        for (let xx = Math.floor(x * step); xx < Math.floor((x + 1) * step); xx++) {
          const i = (yy * SRC + xx) * 3
          r += raw[i]!; g += raw[i + 1]!; b += raw[i + 2]!; k++
        }
      out.set([r / k, g / k, b / k], (y * n + x) * 3)
    }
  return out
}

export function trackRaw(id: string, seed: string): Uint8Array {
  return rawCache.get(id) ?? identicon(seed)
}

export function heartRaw() {
  return HEART
}

/** 2x2 mosaic of four covers, like a playlist cover. */
export function mosaic(raws: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(SRC * SRC * 3)
  const half = SRC / 2
  raws.slice(0, 4).forEach((raw, k) => {
    const ox = (k % 2) * half, oy = Math.floor(k / 2) * half
    for (let y = 0; y < half; y++)
      for (let x = 0; x < half; x++) {
        const si = ((y * 2) * SRC + x * 2) * 3
        out.set(raw.subarray(si, si + 3), ((oy + y) * SRC + ox + x) * 3)
      }
  })
  return out
}

export function placeholderRaw(seed: string) {
  return identicon(seed)
}
