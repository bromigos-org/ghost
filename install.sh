#!/bin/sh
# Install ghost, the coding agent for your terminal, for this user only (no sudo).
#
#   curl -fsSL https://bromigos.org/ghost/install.sh | sh
#   curl -fsSL https://bromigos.org/ghost/install.sh | sh -s -- --version 0.1.0
#   curl -fsSL https://bromigos.org/ghost/install.sh | sh -s -- --setup bromigos
#   curl -fsSL https://bromigos.org/ghost/install.sh | sh -s -- --uninstall
#
# What it does:
#   1. checks for Node.js 22 or newer and npm, and says how to get them if they're missing;
#   2. installs the npm package @bromigos/ghost under ~/.local (the `ghost` command in ~/.local/bin),
#      from the npm registry, or, when the registry doesn't have it, from ghost's GitHub release
#      (checked against the release's sha256);
#   3. runs `ghost host pin`, which fetches the OpenCode build ghost runs on into ghost's own folder;
#   4. prints the next step.
# --setup bromigos sets this computer up with your Bromigos account: the steps above, Node.js fetched from
# nodejs.org into ghost's own folder (checked against its sha256) if it is missing or too old, ~/.local/bin put
# on your PATH in your shell's startup file, and then `ghost setup bromigos`.
# --uninstall removes the package. Your settings and sessions stay; it says where they are.
#
# Settings: GHOST_PREFIX (default ~/.local) and GHOST_SOURCE (an npm spec or tarball to install instead).
#
# The whole script is one function called on the last line, so a download cut short runs nothing.

set -eu

main() {
  package="@bromigos/ghost"
  repo="https://github.com/bromigos-org/ghost"
  prefix="${GHOST_PREFIX:-$HOME/.local}"
  version=""
  action="install"
  setup=""
  start_path="$PATH"

  while [ $# -gt 0 ]; do
    case "$1" in
      --uninstall) action="uninstall" ;;
      --version)
        [ $# -ge 2 ] || fail "--version needs a version, such as 0.1.0"
        version="${2#v}"
        shift
        ;;
      --version=*) version="${1#--version=}"; version="${version#v}" ;;
      --setup)
        [ "${2:-}" = "bromigos" ] || fail "--setup takes bromigos: your Bromigos account"
        setup="bromigos"
        shift
        ;;
      -h | --help)
        say "usage: install.sh [--version X.Y.Z] [--setup bromigos] [--uninstall]"
        say "Installs ghost for this user under \$GHOST_PREFIX (default ~/.local), no sudo."
        exit 0
        ;;
      *) fail "unknown option $1 (try --help)" ;;
    esac
    shift
  done

  case "$prefix" in
    /*) ;;
    *) fail "GHOST_PREFIX must be an absolute path, not $prefix" ;;
  esac

  if [ "$action" = "uninstall" ]; then
    uninstall
  else
    install
  fi
}

say() { printf '%s\n' "$*"; }
# A path under the home folder as ~/..., for messages.
shown() {
  case "$1" in
    "$HOME"/*) printf '~%s' "${1#"$HOME"}" ;;
    *) printf '%s' "$1" ;;
  esac
}
step() { printf '\033[1m==>\033[0m %s\n' "$*"; }
fail() {
  printf 'ghost install: %s\n' "$*" >&2
  exit 1
}

node_help() {
  say ""
  say "ghost needs Node.js 22 or newer, with npm. One way to get it:"
  if [ "$(uname -s)" = "Darwin" ]; then
    say "  brew install node"
  elif command -v pacman >/dev/null 2>&1; then
    say "  sudo pacman -S nodejs npm"
  elif command -v apt-get >/dev/null 2>&1; then
    say "  see https://nodejs.org/en/download (Debian and Ubuntu's own nodejs may be older than 22)"
  elif command -v dnf >/dev/null 2>&1; then
    say "  sudo dnf install nodejs npm"
  else
    say "  https://nodejs.org/en/download"
  fi
  say "  or, without sudo, a version manager such as fnm or nvm: nvm install 22"
  say "Then run this installer again."
}

# Node.js 22 or newer with npm, as the installer finds it now.
node_ready() {
  command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 || return 1
  have=$(node -p 'process.versions.node' 2>/dev/null) || return 1
  have=${have%%.*}
  case "$have" in
    '' | *[!0-9]*) return 1 ;;
  esac
  [ "$have" -ge 22 ]
}

# Node.js from nodejs.org into ghost's own folder, linked into $prefix/bin: no sudo, nothing else changed.
fetch_node() {
  case "$(uname -s)/$(uname -m)" in
    Darwin/arm64) platform="darwin-arm64" ;;
    Darwin/x86_64) platform="darwin-x64" ;;
    Linux/x86_64) platform="linux-x64" ;;
    Linux/aarch64) platform="linux-arm64" ;;
    *) return 0 ;; # check_node then says how to get it
  esac
  dist="https://nodejs.org/dist/latest-v24.x"
  step "Fetching Node.js, which ghost runs on (into ghost's own folder)"
  tmp=$(mktemp -d) || fail "could not make a temporary folder"
  download "$dist/SHASUMS256.txt" "$tmp/sums" || fail "could not download $dist/SHASUMS256.txt"
  line=$(sed -n "/node-v[0-9.]*-$platform\\.tar\\.gz\$/p" "$tmp/sums")
  want=${line%% *}
  file=${line##* }
  [ -n "$want" ] && [ -n "$file" ] || fail "nodejs.org lists no Node.js for $platform"
  download "$dist/$file" "$tmp/$file" || fail "could not download $dist/$file"
  got=$(sha256 "$tmp/$file") || fail "could not compute a sha256 (no sha256sum or shasum)"
  [ "${got%% *}" = "$want" ] || { rm -rf "$tmp"; fail "the downloaded Node.js does not match its sha256; nothing was installed"; }
  home="${XDG_DATA_HOME:-$HOME/.local/share}/ghost-shift/node"
  rm -rf "$home.new"
  mkdir -p "$home.new" "$prefix/bin"
  tar -xzf "$tmp/$file" -C "$home.new" --strip-components 1 || fail "could not unpack Node.js"
  rm -rf "$tmp" "$home"
  mv "$home.new" "$home"
  for tool in node npm npx; do ln -sf "$home/bin/$tool" "$prefix/bin/$tool"; done
  PATH="$prefix/bin:$PATH"
  export PATH
}

# $prefix/bin on PATH in new terminals: one line in the startup file of the person's own shell, once.
keep_on_path() {
  case ":$start_path:" in *":$prefix/bin:"*) return 0 ;; esac
  case "${SHELL:-}" in
    */zsh) rc="$HOME/.zprofile" ;;
    */bash) if [ "$(uname -s)" = "Darwin" ]; then rc="$HOME/.bash_profile"; else rc="$HOME/.bashrc"; fi ;;
    *) return 1 ;;
  esac
  line="export PATH=\"$prefix/bin:\$PATH\""
  if [ -f "$rc" ] && grep -qF "$line" "$rc"; then return 0; fi
  printf '\n# ghost\n%s\n' "$line" >> "$rc" || return 1
  say "Added $(shown "$prefix/bin") to your PATH in $(shown "$rc"), for new terminals."
}

check_node() {
  command -v node >/dev/null 2>&1 || { say "Node.js is not installed." >&2; node_help >&2; exit 1; }
  node_version=$(node -p 'process.versions.node' 2>/dev/null) || fail "could not run node"
  major=${node_version%%.*}
  case "$major" in
    '' | *[!0-9]*) fail "could not read Node's version ($node_version)" ;;
  esac
  if [ "$major" -lt 22 ]; then
    say "Node.js $node_version is too old." >&2
    node_help >&2
    exit 1
  fi
  command -v npm >/dev/null 2>&1 || { say "npm is not installed (Node.js $node_version is)." >&2; node_help >&2; exit 1; }
}

# What to install: GHOST_SOURCE, else the registry's package, else the package from ghost's GitHub
# release (the latest, or the version asked for), checked against the release's sha256.
source_spec() {
  if [ -n "${GHOST_SOURCE:-}" ]; then
    printf '%s' "$GHOST_SOURCE"
    return
  fi
  wanted="$package@${version:-latest}"
  if npm view "$wanted" version >/dev/null 2>&1; then
    printf '%s' "$wanted"
  else
    from_release
  fi
}

# Downloads the release's package and its sha256 into a new temporary folder, checks it, and prints
# the package's path. A release attaches bromigos-ghost.tgz and bromigos-ghost.tgz.sha256.
from_release() {
  if [ -n "$version" ]; then
    base="$repo/releases/download/v$version"
  else
    base="$repo/releases/latest/download"
  fi
  tmp=$(mktemp -d) || fail "could not make a temporary folder"
  say "The npm registry doesn't have $package${version:+@$version} yet; fetching it from $base" >&2
  download "$base/bromigos-ghost.tgz" "$tmp/bromigos-ghost.tgz" || fail "could not download $base/bromigos-ghost.tgz"
  download "$base/bromigos-ghost.tgz.sha256" "$tmp/bromigos-ghost.tgz.sha256" || fail "could not download $base/bromigos-ghost.tgz.sha256"
  read -r want _ < "$tmp/bromigos-ghost.tgz.sha256" || fail "the release's sha256 file is empty"
  got=$(sha256 "$tmp/bromigos-ghost.tgz") || fail "could not compute a sha256 (no sha256sum or shasum)"
  if [ "${got%% *}" != "$want" ]; then
    rm -rf "$tmp"
    fail "the downloaded package does not match the release's sha256; nothing was installed"
  fi
  printf '%s' "$tmp/bromigos-ghost.tgz"
}

download() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    say "neither curl nor wget is installed" >&2
    return 1
  fi
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1"
  else
    return 1
  fi
}

on_path() {
  case ":$PATH:" in
    *":$1:"*) return 0 ;;
  esac
  return 1
}

install() {
  if [ -n "$setup" ] && ! node_ready; then fetch_node; fi
  check_node
  spec=$(source_spec)
  step "Installing ghost from $(shown "$spec") into $(shown "$prefix") (Node.js $node_version)"
  mkdir -p "$prefix"
  npm install --global --prefix "$prefix" --no-audit --no-fund --loglevel=error "$spec" \
    || fail "npm could not install $spec"
  case "$spec" in
    */bromigos-ghost.tgz) [ -z "${GHOST_SOURCE:-}" ] && rm -rf "${spec%/*}" ;;
  esac
  ghost="$prefix/bin/ghost"
  [ -x "$ghost" ] || fail "npm finished, but there is no $ghost"

  step "Fetching the OpenCode build ghost runs on (into ghost's own folder)"
  "$ghost" host pin || fail "ghost is installed, but fetching OpenCode failed; run: $ghost host pin"

  say ""
  say "ghost is installed: $(shown "$ghost")"
  if [ -n "$setup" ]; then
    keep_on_path || say "Put $(shown "$prefix/bin") on your PATH to run ghost by name."
    say ""
    step "Setting this computer up with your Bromigos account"
    if "$ghost" setup bromigos; then return 0; fi
    fail "ghost is installed; finish with: $(shown "$ghost") setup bromigos"
  fi
  if ! on_path "$prefix/bin"; then
    say ""
    say "$(shown "$prefix/bin") is not on your PATH yet. Add this line to your shell's startup file (~/.bashrc, ~/.zshrc):"
    say "  export PATH=\"$prefix/bin:\$PATH\""
  fi
  say ""
  say "Next: connect a model, then start a session in any Git repository."
  say "  With Ollama on this computer:  ghost setup --gateway http://127.0.0.1:11434/v1 --no-key"
  say "  With your own gateway:         ghost setup --gateway https://your-gateway.example/v1"
  say "  Then:                          cd your-project && ghost"
  say "First session, step by step: $repo/blob/main/docs/first-session.md"
}

uninstall() {
  command -v npm >/dev/null 2>&1 || fail "npm is not installed, so there is nothing of ghost's to remove here"
  step "Removing ghost from $(shown "$prefix")"
  npm uninstall --global --prefix "$prefix" --loglevel=error "$package" || fail "npm could not remove $package"
  say "ghost is removed. Your settings and sessions are still here, to delete by hand if you want:"
  say "  ${XDG_CONFIG_HOME:-$HOME/.config}/ghost-shift   settings (and the gateway key, if it's kept in a file)"
  say "  ${XDG_DATA_HOME:-$HOME/.local/share}/ghost-shift   OpenCode builds and the session database"
  say "  ${XDG_STATE_HOME:-$HOME/.local/state}/ghost-shift   session logs and bundles"
  say "A key kept in the login keyring stays there: secret-tool clear service ghost account gateway"
}

main "$@"
