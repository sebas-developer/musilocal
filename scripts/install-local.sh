#!/bin/sh
# Builds Musilocal and installs `musilocal` (+ its audio helper) into /opt/homebrew/bin.
set -e
cd "$(dirname "$0")/.."
mkdir -p bin dist
swiftc -O -o bin/musilocald native/musilocald.swift
bun build src/main.ts --compile --minify --outfile dist/musilocal
cp bin/musilocald dist/musilocald
DEST="${DEST:-/opt/homebrew/bin}"
cp dist/musilocal dist/musilocald "$DEST/"
echo "Installed musilocal to $DEST"
