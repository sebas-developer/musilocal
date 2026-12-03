import type { Helper, HelperEvent } from "./helper"
import type { Library, SavedState, Track } from "./library"

export type Repeat = "off" | "all" | "one"

/** What is playing: a list of tracks (playlist, liked, search) plus a play order over it. */
export class Player {
  ids: string[] = []
  ctx = "" // view key the list came from, e.g. "pl:<id>", "liked"
  order: number[] = []
  pos = -1
  userQueue: string[] = []
  current: string | null = null
  playing = false
  t = 0
  dur = 0
  volume = 0.7
  muted = false
  shuffle = false
  repeat: Repeat = "off"
  error = ""
  onChange: () => void = () => {}

  constructor(private helper: Helper, private lib: Library) {
    helper.onEvent = (e) => this.handle(e)
  }

  restore(s: SavedState) {
    this.volume = s.volume
    this.muted = s.muted
    this.shuffle = s.shuffle
    this.repeat = s.repeat
    this.helper.send({ cmd: "volume", v: this.muted ? 0 : this.volume })
    const last = s.last
    if (last && this.lib.tracks.has(last.track)) {
      this.ids = last.ids.filter((id) => this.lib.tracks.has(id))
      this.ctx = last.ctx
      this.buildOrder(Math.max(0, this.ids.indexOf(last.track)))
      this.load(last.track, false, last.t)
    }
  }

  saved(): Pick<SavedState, "volume" | "muted" | "shuffle" | "repeat" | "last"> {
    return {
      volume: this.volume,
      muted: this.muted,
      shuffle: this.shuffle,
      repeat: this.repeat,
      last: this.current ? { track: this.current, t: this.t, ids: this.ids, ctx: this.ctx } : undefined,
    }
  }

  private handle(e: HelperEvent) {
    switch (e.ev) {
      case "state":
        this.playing = e.playing
        this.t = e.t
        if (e.dur) this.dur = e.dur
        break
      case "pos":
        this.t = e.t
        break
      case "ended":
        this.playing = false
        this.next(true)
        return
      case "remote":
        e.action === "next" ? this.next() : this.prev()
        return
      case "error":
        this.error = e.message
        this.playing = false
        break
    }
    this.onChange()
  }

  get track(): Track | undefined {
    return this.current ? this.lib.tracks.get(this.current) : undefined
  }

  private load(id: string, autoplay = true, at = 0) {
    const t = this.lib.tracks.get(id)
    if (!t) return
    this.current = id
    this.t = at
    this.dur = t.duration
    this.error = ""
    this.helper.send({ cmd: "load", path: this.lib.path(t), title: t.title, artist: t.artist, album: t.album, play: autoplay, at })
    this.onChange()
  }

  private buildOrder(keepIndex: number) {
    const n = this.ids.length
    this.order = [...Array(n).keys()]
    if (this.shuffle && n > 1) {
      const rest = this.order.filter((i) => i !== keepIndex)
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[rest[i], rest[j]] = [rest[j]!, rest[i]!]
      }
      this.order = [keepIndex, ...rest]
      this.pos = 0
    } else this.pos = keepIndex
  }

  /** Starts playing a list from one of its tracks (or a random one when shuffling and index is -1). */
  playList(ids: string[], index: number, ctx: string) {
    if (!ids.length) return
    this.ids = [...ids]
    this.ctx = ctx
    const start = index >= 0 ? index : this.shuffle ? Math.floor(Math.random() * ids.length) : 0
    this.buildOrder(start)
    this.load(this.ids[start]!)
  }

  toggle() {
    if (!this.current) return
    this.helper.send({ cmd: "toggle" })
  }

  next(auto = false) {
    if (auto && this.repeat === "one" && this.current) return this.load(this.current)
    const q = this.userQueue.shift()
    if (q) return this.load(q)
    if (!this.order.length) return
    let p = this.pos + 1
    if (p >= this.order.length) {
      if (this.repeat === "off" && auto) {
        this.pos = 0
        this.load(this.ids[this.order[0]!]!, false)
        return
      }
      if (this.shuffle) this.buildOrder(this.order[this.order.length - 1]!), (p = 1 % this.order.length)
      else p = 0
    }
    this.pos = p
    this.load(this.ids[this.order[p]!]!)
  }

  prev() {
    if (this.t > 3 || !this.order.length) return this.seek(0)
    this.pos = Math.max(0, this.pos - 1)
    this.load(this.ids[this.order[this.pos]!]!)
  }

  /** Plays the song at a position in the play order. */
  jumpOrder(p: number) {
    if (p < 0 || p >= this.order.length) return
    this.pos = p
    this.load(this.ids[this.order[p]!]!)
  }

  /** Goes to the previous song in play order, whatever the position in this one. */
  back() {
    if (this.pos <= 0 || !this.order.length) return this.seek(0)
    this.pos--
    this.load(this.ids[this.order[this.pos]!]!)
  }

  seek(t: number) {
    this.t = Math.max(0, Math.min(t, this.dur))
    this.helper.send({ cmd: "seek", t: this.t })
    this.onChange()
  }

  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v))
    this.muted = false
    this.helper.send({ cmd: "volume", v: this.volume })
    this.onChange()
  }

  toggleMute() {
    this.muted = !this.muted
    this.helper.send({ cmd: "volume", v: this.muted ? 0 : this.volume })
    this.onChange()
  }

  toggleShuffle() {
    this.shuffle = !this.shuffle
    const cur = this.order[this.pos] ?? 0
    if (this.ids.length) this.buildOrder(cur)
    this.onChange()
  }

  cycleRepeat() {
    this.repeat = this.repeat === "off" ? "all" : this.repeat === "all" ? "one" : "off"
    this.onChange()
  }

  /** Tracks still to come from the list (not the user queue), in play order. */
  upNext(limit = 200): string[] {
    const out: string[] = []
    for (let p = this.pos + 1; p < this.order.length && out.length < limit; p++) out.push(this.ids[this.order[p]!]!)
    return out
  }

  addToQueue(id: string) {
    this.userQueue.push(id)
    this.onChange()
  }

  playNext(id: string) {
    this.userQueue.unshift(id)
    this.onChange()
  }

  removeFromQueue(i: number) {
    this.userQueue.splice(i, 1)
    this.onChange()
  }

  moveInQueue(from: number, to: number) {
    const [id] = this.userQueue.splice(from, 1)
    this.userQueue.splice(to, 0, id!)
    this.onChange()
  }

  /** Jumps to an item in the user queue, dropping the ones before it. */
  jumpQueue(i: number) {
    const id = this.userQueue[i]
    if (!id) return
    this.userQueue.splice(0, i + 1)
    this.load(id)
  }

  /** Jumps to an item in up-next. */
  jumpNext(k: number) {
    const p = this.pos + 1 + k
    if (p >= this.order.length) return
    this.pos = p
    this.load(this.ids[this.order[p]!]!)
  }

  /** Called when songs are removed from the library. */
  forget(ids: string[]) {
    if (!ids.length) return
    const gone = new Set(ids)
    this.userQueue = this.userQueue.filter((id) => !gone.has(id))
    if (this.current && gone.has(this.current)) {
      this.helper.send({ cmd: "stop" })
      this.current = null
      this.playing = false
    }
    const cur = this.ids[this.order[this.pos] ?? -1]
    this.ids = this.ids.filter((id) => !gone.has(id))
    this.buildOrder(Math.max(0, cur ? this.ids.indexOf(cur) : 0))
    this.onChange()
  }
}
