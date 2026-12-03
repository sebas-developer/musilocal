// Serves scripts/view.html, which paints captured frames (from shot.ts / screens.ts) onto a canvas
// the way Ghostty/kitty draw them. Optional fonts: SYM_FONT=<Symbols Nerd Font .ttf>, JBM_DIR=<JetBrains Mono webfonts dir>.
// Usage: bun scripts/preview.ts [frames.json]   then open http://localhost:4717/?s=<scene>&scale=2
const frames = process.argv[2] ?? "scratch/frames.json"
const file = (p?: string) => (p ? new Response(Bun.file(p)) : new Response("", { status: 404 }))
Bun.serve({
  port: 4717,
  fetch(req) {
    const u = new URL(req.url)
    if (u.pathname === "/frames.json") return file(frames)
    if (u.pathname === "/sym.ttf") return file(process.env.SYM_FONT)
    if (u.pathname === "/jbm.woff2") return file(process.env.JBM_DIR && process.env.JBM_DIR + "/JetBrainsMono-Regular.woff2")
    if (u.pathname === "/jbm-bold.woff2") return file(process.env.JBM_DIR && process.env.JBM_DIR + "/JetBrainsMono-Bold.woff2")
    return new Response(Bun.file(import.meta.dir + "/view.html"), { headers: { "content-type": "text/html" } })
  },
})
console.log("preview on http://localhost:4717/?s=<scene>")
