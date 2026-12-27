#!/bin/sh
# CI: installs this commit's package with install.sh in a clean home, asks `ghost doctor` for its models, and uninstalls
# it. Used on Linux (ci.yml, the forge's lab-checks.yml) and on a Mac (mac.yml). Needs RUNNER_TEMP, a folder of its own.
set -eu
tarball="$PWD/$(npm pack --silent | tail -n 1)"
export HOME="$RUNNER_TEMP/home"
mkdir -p "$HOME"
GHOST_SOURCE="$tarball" sh install.sh > "$RUNNER_TEMP/install.log" || { cat "$RUNNER_TEMP/install.log"; exit 1; }
cat "$RUNNER_TEMP/install.log"
grep -q "ghost is installed: ~/.local/bin/ghost" "$RUNNER_TEMP/install.log"
"$HOME/.local/bin/ghost" doctor --models > "$RUNNER_TEMP/doctor.log" || { cat "$RUNNER_TEMP/doctor.log"; exit 1; }
cat "$RUNNER_TEMP/doctor.log"
grep -q ' @lead$' "$RUNNER_TEMP/doctor.log"
ls "$HOME/.local/share/ghost-shift/hosts/"
sh install.sh --uninstall
test ! -e "$HOME/.local/bin/ghost"
