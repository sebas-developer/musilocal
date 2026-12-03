#!/bin/sh
# Musilocal installer for macOS and Linux.
#   curl -fsSL https://raw.githubusercontent.com/sebas-developer/musilocal/main/install.sh | sh
# Options (env): MUSILOCAL_DIR=<install dir>, MUSILOCAL_VERSION=<tag, default latest>
set -e

REPO="sebas-developer/musilocal"
say() { printf '  %s\n' "$1"; }
die() { printf '\n  error: %s\n\n' "$1" >&2; exit 1; }

os=$(uname -s)
arch=$(uname -m)
case "$os" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) die "unsupported system: $os (on Windows, use the PowerShell command)" ;;
esac
case "$arch" in
  x86_64 | amd64) arch=x64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) die "unsupported CPU: $arch" ;;
esac

# Install dir: an existing writable bin dir on PATH, else ~/.local/bin
dir="$MUSILOCAL_DIR"
if [ -z "$dir" ]; then
  for d in /opt/homebrew/bin /usr/local/bin; do
    case ":$PATH:" in *":$d:"*) [ -w "$d" ] && dir="$d" && break ;; esac
  done
  [ -z "$dir" ] && dir="$HOME/.local/bin"
fi

if [ -n "$MUSILOCAL_VERSION" ]; then
  url="https://github.com/$REPO/releases/download/$MUSILOCAL_VERSION/musilocal-$os-$arch.tar.gz"
else
  url="https://github.com/$REPO/releases/latest/download/musilocal-$os-$arch.tar.gz"
fi

printf '\n  musilocal · %s-%s\n\n' "$os" "$arch"
say "downloading $url"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$url" -o "$tmp/m.tar.gz" || die "download failed"
tar -xzf "$tmp/m.tar.gz" -C "$tmp"
mkdir -p "$dir"
for f in musilocal musilocald; do
  [ -f "$tmp/$f" ] && mv -f "$tmp/$f" "$dir/$f" && chmod +x "$dir/$f"
done
say "installed to $dir/musilocal"

case ":$PATH:" in
  *":$dir:"*) ;;
  *) say "add it to your PATH:  export PATH=\"$dir:\$PATH\"" ;;
esac

# Linux plays audio with mpv and reads tags/covers with ffmpeg.
if [ "$os" = linux ]; then
  missing=""
  command -v mpv >/dev/null 2>&1 || missing="$missing mpv"
  command -v ffprobe >/dev/null 2>&1 || missing="$missing ffmpeg"
  if [ -n "$missing" ]; then
    if command -v apt-get >/dev/null 2>&1; then cmd="sudo apt-get install -y$missing"
    elif command -v dnf >/dev/null 2>&1; then cmd="sudo dnf install -y$missing"
    elif command -v pacman >/dev/null 2>&1; then cmd="sudo pacman -S --needed$missing"
    elif command -v zypper >/dev/null 2>&1; then cmd="sudo zypper install -y$missing"
    elif command -v apk >/dev/null 2>&1; then cmd="sudo apk add$missing"
    else cmd=""; fi
    printf '\n'
    say "musilocal needs:$missing"
    if [ -n "$cmd" ] && [ -r /dev/tty ]; then
      printf '  install now with "%s"? [Y/n] ' "$cmd"
      read -r reply </dev/tty || reply=n
      case "$reply" in n* | N*) say "skipped. run later: $cmd" ;; *) sh -c "$cmd" ;; esac
    else
      say "install them with your package manager${cmd:+: $cmd}"
    fi
  fi
fi

printf '\n  run: musilocal\n'
say "best in Ghostty, kitty or WezTerm (built-in icon font). Mouse works everywhere."
printf '\n'
