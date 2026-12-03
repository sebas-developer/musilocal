#!/bin/sh
# Builds release archives for every platform into dist/release. Run on macOS (the Swift helper needs it).
set -e
cd "$(dirname "$0")/.."
VERSION="${1:-dev}"
OUT=dist/release
rm -rf "$OUT" && mkdir -p "$OUT" bin
bun install --os='*' --cpu='*' >/dev/null

# Universal macOS audio helper (Apple Silicon + Intel)
swiftc -O -target arm64-apple-macos12 -o bin/musilocald-arm64 native/musilocald.swift
swiftc -O -target x86_64-apple-macos12 -o bin/musilocald-x64 native/musilocald.swift
lipo -create -output bin/musilocald bin/musilocald-arm64 bin/musilocald-x64

build() { # bun target, archive name, binary name
  dir="$OUT/$2"
  mkdir -p "$dir"
  bun build src/main.ts --compile --minify --define "process.env.MUSILOCAL_VERSION=\"$VERSION\"" --target="bun-$1" --outfile "$dir/$3"
}
for a in arm64 x64; do
  build "darwin-$a" "musilocal-darwin-$a" musilocal
  cp bin/musilocald "$OUT/musilocal-darwin-$a/"
done
build linux-x64 musilocal-linux-x64 musilocal
build linux-arm64 musilocal-linux-arm64 musilocal
build windows-x64 musilocal-windows-x64 musilocal.exe

cd "$OUT"
for d in musilocal-darwin-* musilocal-linux-*; do tar -czf "$d.tar.gz" -C "$d" . && rm -rf "$d"; done
(cd musilocal-windows-x64 && zip -q -r ../musilocal-windows-x64.zip .) && rm -rf musilocal-windows-x64
shasum -a 256 *.tar.gz *.zip > SHA256SUMS
ls -la
