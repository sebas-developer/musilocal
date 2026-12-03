// musilocald: tiny audio + metadata helper for the Musilocal TUI.
// Speaks JSON lines: commands on stdin, events on stdout. Exits when stdin closes.
import AppKit
import AVFoundation
import Foundation
import MediaPlayer

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ d: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: d),
          let s = String(data: data, encoding: .utf8) else { return }
    print(s)
}

final class Engine: NSObject, AVAudioPlayerDelegate {
    var player: AVAudioPlayer?
    var timer: Timer?
    var volume: Float = 0.8
    var info: [String: Any] = [:]

    override init() {
        super.init()
        let rc = MPRemoteCommandCenter.shared()
        rc.playCommand.addTarget { [weak self] _ in self?.play(); return .success }
        rc.pauseCommand.addTarget { [weak self] _ in self?.pause(); return .success }
        rc.togglePlayPauseCommand.addTarget { [weak self] _ in self?.toggle(); return .success }
        rc.nextTrackCommand.addTarget { _ in emit(["ev": "remote", "action": "next"]); return .success }
        rc.previousTrackCommand.addTarget { _ in emit(["ev": "remote", "action": "prev"]); return .success }
        rc.changePlaybackPositionCommand.addTarget { [weak self] e in
            guard let e = e as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            self?.seek(e.positionTime)
            return .success
        }
    }

    func load(_ path: String, title: String, artist: String, album: String, autoplay: Bool, at: Double) {
        stopTimer()
        player?.stop()
        player = nil
        do {
            let p = try AVAudioPlayer(contentsOf: URL(fileURLWithPath: path))
            p.delegate = self
            p.volume = volume
            p.prepareToPlay()
            if at > 0 { p.currentTime = at }
            player = p
            info = [
                MPMediaItemPropertyTitle: title,
                MPMediaItemPropertyArtist: artist,
                MPMediaItemPropertyAlbumTitle: album,
                MPMediaItemPropertyPlaybackDuration: p.duration,
            ]
            loadArtwork(path)
            if autoplay { play() } else { publish() }
        } catch {
            emit(["ev": "error", "message": "Can't play this file", "path": path])
        }
    }

    func loadArtwork(_ path: String) {
        Task {
            guard let data = await artworkData(URL(fileURLWithPath: path)),
                  let img = NSImage(data: data) else { return }
            await MainActor.run {
                self.info[MPMediaItemPropertyArtwork] = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
                MPNowPlayingInfoCenter.default().nowPlayingInfo = self.nowInfo()
            }
        }
    }

    func play() {
        guard let p = player else { return }
        p.play()
        startTimer()
        publish()
    }

    func pause() {
        player?.pause()
        stopTimer()
        publish()
    }

    func toggle() { (player?.isPlaying ?? false) ? pause() : play() }

    func seek(_ t: Double) {
        guard let p = player else { return }
        p.currentTime = max(0, min(t, p.duration))
        publish()
    }

    func setVolume(_ v: Float) {
        volume = max(0, min(1, v))
        player?.volume = volume
    }

    func stop() {
        stopTimer()
        player?.stop()
        player = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        MPNowPlayingInfoCenter.default().playbackState = .stopped
        emit(["ev": "state", "playing": false, "t": 0, "dur": 0])
    }

    // One 1 Hz timer, only while playing.
    func startTimer() {
        guard timer == nil else { return }
        let t = Timer(timeInterval: 1.0, repeats: true) { [weak self] _ in self?.tick() }
        t.tolerance = 0.25
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    func stopTimer() {
        timer?.invalidate()
        timer = nil
    }

    func tick() {
        guard let p = player else { return }
        emit(["ev": "pos", "t": p.currentTime])
    }

    func nowInfo() -> [String: Any] {
        var i = info
        i[MPNowPlayingInfoPropertyElapsedPlaybackTime] = player?.currentTime ?? 0
        i[MPNowPlayingInfoPropertyPlaybackRate] = (player?.isPlaying ?? false) ? 1.0 : 0.0
        return i
    }

    func publish() {
        let playing = player?.isPlaying ?? false
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nowInfo()
        MPNowPlayingInfoCenter.default().playbackState = playing ? .playing : .paused
        emit(["ev": "state", "playing": playing, "t": player?.currentTime ?? 0, "dur": player?.duration ?? 0])
    }

    func audioPlayerDidFinishPlaying(_ p: AVAudioPlayer, successfully flag: Bool) {
        stopTimer()
        emit(["ev": "ended"])
    }
}

func artworkData(_ url: URL) async -> Data? {
    let asset = AVURLAsset(url: url)
    var items = (try? await asset.load(.commonMetadata)) ?? []
    if !items.contains(where: { $0.commonKey == .commonKeyArtwork }) {
        for fmt in (try? await asset.load(.availableMetadataFormats)) ?? [] {
            items += (try? await asset.loadMetadata(for: fmt)) ?? []
        }
    }
    for item in items where item.commonKey == .commonKeyArtwork {
        if let d = try? await item.load(.dataValue) { return d }
    }
    return nil
}

/// Reads tags and duration, and writes cover art as raw RGB (size x size, center-cropped).
func probe(id: String, path: String, artOut: String, size: Int) async {
    let url = URL(fileURLWithPath: path)
    let asset = AVURLAsset(url: url)
    var out: [String: Any] = ["ev": "probe", "id": id, "ok": true]
    if let d = try? await asset.load(.duration), d.isNumeric { out["duration"] = d.seconds }
    let items = (try? await asset.load(.commonMetadata)) ?? []
    for item in items {
        guard let key = item.commonKey else { continue }
        let s = try? await item.load(.stringValue)
        switch key {
        case .commonKeyTitle: if let s { out["title"] = s }
        case .commonKeyArtist: if let s { out["artist"] = s }
        case .commonKeyAlbumName: if let s { out["album"] = s }
        default: break
        }
    }
    if let data = await artworkData(url), writeArt(data, to: artOut, size: size) {
        out["art"] = true
    }
    if out["duration"] == nil, let p = try? AVAudioPlayer(contentsOf: url) { out["duration"] = p.duration }
    emit(out)
}

func writeArt(_ data: Data, to path: String, size: Int) -> Bool {
    guard let src = CGImageSourceCreateWithData(data as CFData, nil),
          let img = CGImageSourceCreateImageAtIndex(src, 0, nil),
          let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: size * 4,
                              space: CGColorSpace(name: CGColorSpace.sRGB)!,
                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return false }
    ctx.interpolationQuality = .high
    let w = CGFloat(img.width), h = CGFloat(img.height), s = CGFloat(size)
    let scale = max(s / w, s / h)
    let dw = w * scale, dh = h * scale
    ctx.draw(img, in: CGRect(x: (s - dw) / 2, y: (s - dh) / 2, width: dw, height: dh))
    guard let px = ctx.data?.assumingMemoryBound(to: UInt8.self) else { return false }
    var rgb = [UInt8](repeating: 0, count: size * size * 3)
    for i in 0..<(size * size) {
        rgb[i * 3] = px[i * 4]
        rgb[i * 3 + 1] = px[i * 4 + 1]
        rgb[i * 3 + 2] = px[i * 4 + 2]
    }
    return FileManager.default.createFile(atPath: path, contents: Data(rgb))
}

let engine = Engine()

func handle(_ line: String) {
    guard let data = line.data(using: .utf8),
          let m = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          let cmd = m["cmd"] as? String else { return }
    let num = { (k: String) in (m[k] as? NSNumber)?.doubleValue ?? 0 }
    let str = { (k: String) in m[k] as? String ?? "" }
    switch cmd {
    case "load": engine.load(str("path"), title: str("title"), artist: str("artist"), album: str("album"),
                             autoplay: (m["play"] as? Bool) ?? true, at: num("at"))
    case "play": engine.play()
    case "pause": engine.pause()
    case "toggle": engine.toggle()
    case "seek": engine.seek(num("t"))
    case "volume": engine.setVolume(Float(num("v")))
    case "stop": engine.stop()
    case "probe":
        let id = str("id"), path = str("path"), art = str("art")
        let size = Int(num("size")) > 0 ? Int(num("size")) : 64
        Task { await probe(id: id, path: path, artOut: art, size: size) }
    case "quit": exit(0)
    default: break
    }
}

Thread {
    while let line = readLine() {
        DispatchQueue.main.async { handle(line) }
    }
    exit(0)
}.start()

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
emit(["ev": "ready"])
app.run()
