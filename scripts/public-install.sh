#!/bin/sh
# Installs ghost from its public address, as someone with a new computer does, and checks it is the version
# expected: the published installer, the published release, up to the sign-in (no account is touched).
#
#   public-install.sh [<version>]     no version: whatever the installer finds newest
#
# .github/workflows/public-install.yml runs it on a Mac after each release. Everything goes into a throwaway home.
set -eu

version="${1:-}"
home=$(mktemp -d)
log=$(mktemp)
trap 'rm -rf "$home" "$log"' EXIT
address=https://bromigos.org/ghost/install.sh

# Only what the system itself has: no Node.js and no Homebrew of the runner's.
fresh() { env -i HOME="$home" USER="${USER:-new}" SHELL="${SHELL:-/bin/sh}" TERM=dumb PATH=/usr/bin:/bin:/usr/sbin:/sbin "$@"; }
stop() {
  echo "public-install: $*" >&2
  exit 1
}

# The sign-in points at an address that answers nothing, so the setup stops there.
code=0
fresh BROMIGOS_AUTH_URL=https://127.0.0.1:1 sh -c "curl -fsSL $address | sh -s -- --setup bromigos" > "$log" 2>&1 || code=$?
cat "$log"
[ "$code" = 1 ] || stop "the installer ended with $code, not at the sign-in"
grep -q "the account service at 127.0.0.1:1 did not answer" "$log" || stop "the setup did not reach the sign-in"
grep -q "finish with: ~/.local/bin/ghost setup bromigos" "$log" || stop "it does not say how to finish"

node=$home/.local/share/ghost-shift/node/bin
got=$(fresh PATH="$home/.local/bin:$node:/usr/bin:/bin:/usr/sbin:/sbin" ghost --version)
echo "installed: $got"
[ -z "$version" ] || case " $got " in *" $version "*) ;; *) stop "expected $version" ;; esac

# The companies' tools this version installs on a Mac with Apple silicon: the pinned file is there, and it runs.
if [ "$(uname -s)-$(uname -m)" = Darwin-arm64 ]; then
  file=$(find "$home/.local" -path '*/packages/account/src/computer.js' | head -n 1)
  [ -n "$file" ] || stop "the installed package has no packages/account/src/computer.js"
  pinned() { fresh PATH="$node:/usr/bin:/bin" node -e 'import(process.argv[1]).then(({ COMPANY_TOOLS: t }) => console.log(t[process.argv[2]]))' "$file" "$1"; }
  curl -fsSL -o "$home/tools.sh" "$(pinned url)"
  echo "$(pinned sha256)  $home/tools.sh" | shasum -a 256 -c - || stop "the companies' tools are not the file this version pins"
  fresh sh "$home/tools.sh"
  fresh "$home/.local/bin/bromigos-mcp" --help > /dev/null || stop "bromigos-mcp does not start"
fi

fresh sh -c "curl -fsSL $address | sh -s -- --uninstall"
for gone in .local/bin/ghost .local/bin/node .local/bin/npm .local/lib/node_modules/@bromigos/ghost .local/share/ghost-shift/node; do
  [ ! -e "$home/$gone" ] && [ ! -L "$home/$gone" ] || stop "it left ~/$gone"
done
# shellcheck disable=SC2016 # the line is written with $PATH in it, unexpanded
if grep -qsF '.local/bin:$PATH' "$home/.zprofile" "$home/.bash_profile" "$home/.bashrc"; then stop "it left its PATH line"; fi
echo "public-install: passed"
