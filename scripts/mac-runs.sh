#!/bin/sh
# What became of a workflow run's macOS job (.github/workflows/mac.yml), and asking again for a runner.
#
#   mac-runs.sh result <run id>   success, failure, no_runner (it was never given a runner), running or none
#   mac-runs.sh failed <run id>   what failed in it: the steps, and the tests by name, a line each
#   mac-runs.sh passed <sha>      exit 0 when the macOS job has passed on that commit, 1 when not
#   mac-runs.sh wait <sha>        waits until it has (exit 0), or has failed or the time is over (exit 1)
#   mac-runs.sh retry             macos-retry.yml: after a run, asks again for a runner, or says how it went
#
# A hosted macOS job that waits about 15 minutes for a runner is cancelled with no step, unlike a job that ran
# into its time limit. Talks to GitHub with `gh`: GH_TOKEN and GH_REPO must be set.
set -eu

job="Unit tests (Node 22, 24) and installer on macOS"
tries="${MAC_TRIES:-6}"

# The newest attempt's macOS job of a run.
result() {
  gh api "repos/$GH_REPO/actions/runs/$1/jobs?filter=latest&per_page=100" --jq "
    [.jobs[] | select(.name | endswith(\"$job\"))] | last
    | if . == null then \"none\"
      elif .status != \"completed\" then \"running\"
      elif .conclusion == \"success\" then \"success\"
      elif .conclusion == \"skipped\" then \"none\"
      elif .conclusion == \"cancelled\" and (.steps | length) == 0 then \"no_runner\"
      else \"failure\" end"
}

# The names come from the end of the test runner's output ("failing tests:"), and are shown as code. A log that can't be
# read leaves the steps. gh keeps a log's colours only when told to, and an older one doesn't know that option.
failed() {
  gh api "repos/$GH_REPO/actions/runs/$1/jobs?filter=latest&per_page=100" --jq "
    [.jobs[] | select(.name | endswith(\"$job\"))] | last | .id, (.steps[] | select(.conclusion == \"failure\") | .name)" | {
    read -r id || exit 0
    sed 's/^/- failed: /'
    log="repos/$GH_REPO/actions/jobs/$id/logs"
    { gh api --allow-escape-sequences "$log" 2>/dev/null || gh api "$log" 2>/dev/null || true; } |
      awk '
        { sub(/\r$/, ""); sub(/^[0-9TZ:.-]+ /, ""); gsub(/\033\[[0-9;]*m/, "") }
        /^✖ failing tests:/ { inside = 1; next }
        /^##\[/ { inside = 0 }
        inside && /^test at / { place = substr($0, 9); next }
        inside && /^✖ / {
          name = substr($0, length("✖ ") + 1); sub(/ \([0-9.]+ms\)$/, "", name); gsub(/`/, "", name)
          line = "- test: `" name "`" (place == "" ? "" : " (" place ")"); place = ""
          if (!seen[line]++ && ++count <= 10) print line
        }
        END { if (count > 10) print "- and " count - 10 " more tests" }'
  }
}

# The macOS job's newest result on a commit in each workflow: a pass in any of them is a pass of that commit.
on_commit() {
  gh api "repos/$GH_REPO/commits/$1/check-runs?per_page=100&filter=latest" --paginate --jq "
    .check_runs[] | select(.app.slug == \"github-actions\" and (.name | endswith(\"$job\"))) | .conclusion // .status"
}

passed() { on_commit "$1" | grep -qx success; }

status() {
  gh api --silent "repos/$GH_REPO/statuses/$SHA" -f state="$1" -f context="macOS runner" -f description="$2" -f target_url="$RUN_URL"
}

# Whether the run's commit is still the one that matters: a run that a newer push replaced was cancelled too. A
# release's tag does not move.
still_newest() {
  if [ "$WORKFLOW" = Release ]; then return 0; fi
  if [ "$EVENT" = pull_request ]; then
    gh api "repos/$GH_REPO/commits/$SHA/pulls" --jq '.[] | select(.state == "open") | .head.sha' | grep -qx "$SHA"
  else
    [ "$(gh api "repos/$GH_REPO/commits/main" --jq .sha)" = "$SHA" ]
  fi
}

retry() {
  got=$(result "$RUN_ID")
  case "$got" in
    success | failure)
      # Only a commit that was told "no runner" needs to hear how it ended.
      [ "$ATTEMPT" -gt 1 ] || exit 0
      if [ "$got" = success ]; then
        status success "A Mac took the job and it passed"
      else
        status failure "A Mac took the job and it failed"
      fi
      ;;
    no_runner)
      if ! still_newest; then
        echo "a newer commit replaced $SHA: nothing to ask again"
        exit 0
      fi
      if [ "$ATTEMPT" -ge "$tries" ]; then
        status error "No Mac runner after $ATTEMPT tries; run the job again by hand"
        if [ "$WORKFLOW" = macOS ] && [ "$BRANCH" = main ] && [ "$EVENT" != pull_request ]; then
          MAC=no_runner LAST=1 sh "$(dirname "$0")/macos-ci-issue.sh"
        fi
        exit 0
      fi
      status pending "No Mac runner was free: asking again (try $((ATTEMPT + 1)) of $tries)"
      gh run rerun "$RUN_ID" --failed
      ;;
    *) echo "no macOS job to look at ($got)" ;;
  esac
}

wait_for() {
  waited=0
  until passed "$1"; do
    if on_commit "$1" | grep -qx failure; then
      echo "the macOS job failed on $1" >&2
      exit 1
    fi
    waited=$((waited + 1))
    if [ "$waited" -gt "${MAC_WAITS:-75}" ]; then
      echo "no macOS pass on $1 yet" >&2
      exit 1
    fi
    sleep "${MAC_WAIT_SECONDS:-120}"
  done
  echo "the macOS job passed on $1"
}

case "${1:-}" in
  result) result "$2" ;;
  failed) failed "$2" ;;
  passed) passed "$2" ;;
  wait) wait_for "$2" ;;
  retry) retry ;;
  *)
    echo "usage: mac-runs.sh result <run id> | failed <run id> | passed <sha> | wait <sha> | retry" >&2
    exit 2
    ;;
esac
