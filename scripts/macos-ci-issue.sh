#!/bin/sh
# Keeps the one issue "macOS CI is red" in step with a macOS run on main (.github/workflows/macos.yml).
# Red (the job ran and failed): open the issue with the run's link, or comment on it when it is already open.
# Green: close it. No runner: macos-retry.yml asks again, and only after its last try says so here. Anything else:
# leave it as it is.
#
# Reads MAC and FAILED (what scripts/mac-runs.sh result and failed say), RUN_URL, EVENT and SHA; talks to GitHub with
# `gh`, so GH_TOKEN and GH_REPO must be set. LAST=1 is macos-retry.yml's last try.
set -eu

title="macOS CI is red"

case "$MAC" in
  success) red="" ;;
  failure) red="${FAILED:-- unit tests or installer: failed}" ;;
  no_runner)
    if [ "${LAST:-}" != 1 ]; then
      echo "no macOS runner yet: it is asked for again; the issue stays as it is"
      exit 0
    fi
    red="- no hosted macOS runner took the job, at any try"
    ;;
  *)
    echo "the macOS job did not run ($MAC); the issue stays as it is"
    exit 0
    ;;
esac

number=$(gh issue list --state open --search "in:title \"$title\"" --json number,title \
  --jq "map(select(.title == \"$title\")) | .[0].number // empty")

short=$(printf '%s' "$SHA" | cut -c1-7)
if [ -n "$red" ]; then
  body=$(printf 'macOS CI is red on main at %s (%s run).\n\n%s\n\nRun: %s\n\nThis issue closes itself when a macOS run on main is green again.' "$short" "$EVENT" "$red" "$RUN_URL")
  if [ -n "$number" ]; then
    gh issue comment "$number" --body "$body"
    echo "red: commented on #$number"
  else
    gh issue create --title "$title" --body "$body"
    echo "red: opened the issue"
  fi
elif [ -n "$number" ]; then
  gh issue close "$number" --comment "Green again on main at $short ($EVENT run): $RUN_URL"
  echo "green: closed #$number"
else
  echo "green: no issue open"
fi
