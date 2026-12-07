#!/bin/sh
# Keeps the one issue "macOS CI is red" in step with a macOS run on main (.github/workflows/macos.yml).
# Red (a job failed, or was cancelled, which includes never getting a runner): open the issue with the
# run's link, or comment on it when it is already open. Green: close it. Skipped: leave it as it is.
#
# Reads UNIT and INSTALL (the jobs' results), RUN_URL, EVENT and SHA; talks to GitHub with `gh`, so
# GH_TOKEN and GH_REPO must be set.
set -eu

title="macOS CI is red"

red=""
for job in unit install; do
  if [ "$job" = unit ]; then result="$UNIT" label="unit tests"; else result="$INSTALL" label="installer"; fi
  case "$result" in
    success) ;;
    failure) red="$red- $label: failed
" ;;
    cancelled) red="$red- $label: cancelled (with no log, this usually means no hosted macOS runner took the job)
" ;;
    *)
      echo "the $label did not run ($result); the issue stays as it is"
      exit 0
      ;;
  esac
done

number=$(gh issue list --state open --search "in:title \"$title\"" --json number,title \
  --jq "map(select(.title == \"$title\")) | .[0].number // empty")

short=$(printf '%s' "$SHA" | cut -c1-7)
if [ -n "$red" ]; then
  body=$(printf 'macOS CI is red on main at %s (%s run).\n\n%s\nRun: %s\n\nThis issue closes itself when a macOS run on main is green again.' "$short" "$EVENT" "$red" "$RUN_URL")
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
