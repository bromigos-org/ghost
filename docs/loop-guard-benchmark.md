# Loop guard benchmark protocol

The upstream harness is `bromigos-org/ghost`. Its [runner](../bench/run.mjs) produces one row per
run, and its [reporter](../bench/report.mjs) compares the arms. Both parts were filed in
[ghost#26](https://github.com/bromigos-org/ghost/issues/26):

- **Implementation.** The stop-at-first arm landed in [PR #30](https://github.com/bromigos-org/ghost/pull/30)
  (`0c400cf`), whose commit message marks it as part of #26.
- **Benchmark run.** The b2 run and its runner fix are documented in
  [PR #32](https://github.com/bromigos-org/ghost/pull/32) (`169925c`), also marked as part of #26.
  The completed run is summarized in [PR #39](https://github.com/bromigos-org/ghost/pull/39) (`8ce1e93`).

## Run the matched cases

Use the frozen b1 cases (20 regression and 10 capability cases) from the benchmark operator's
case manifest. For each case, run each arm once. Start each run in a fresh sandbox checkout at the
case's recorded base commit. Reuse the same task text, case ID, OpenCode version, and lab model route
for all three runs. Rotate the order of the arms across cases. Give each run the same 60-step budget
and 30-minute limit.

| Runner arm | Loop guard behavior |
| --- | --- |
| `baseline` | Guard off. |
| `guard` (redirect-first) | Redirect at the first confirmed loop and stop at the next confirmed loop. |
| `stop_first` (stop-at-first-confirmed-loop) | Use the same detector and stop at the first confirmed loop. |

Escalation and model fallover are disabled for all arms. With the lab gateway configured, run this
from the harness checkout for each case and arm. Set `arm` to one of the three values above and
write `row_file` outside the case checkout. Use the same `host_version` for the entire batch.

```sh
node bench/run.mjs --dir "$case_checkout" --task-file "$task_file" \
  --case "$case_id" --host "$host_version" --model "$model" --arm "$arm" \
  --steps 60 --minutes 30 --out "$row_file"
```

## Score and compare

Run the case's checks against the changes in each arm's checkout without gateway access. Set the
row's `pass` to `true` or `false` from those checks. Leave it unset for cases without a runnable check.
Assemble one row per case and arm into `rows.jsonl`, then run `node bench/report.mjs rows.jsonl`.

- **Pass count** (`passed`) is the number of rows with `pass: true` per arm. Report `scored` alongside
  it to show the number of cases with a verdict.
- **Total tokens** (`tokens_total`) sums OpenCode's input and output tokens across all rows in each arm,
  including unscored cases. It excludes cache-read counts. Flag missing token data before interpreting
  savings because the reporter adds zero for missing counts.

Use the report's `lost` lists to see which scored cases passed in another arm and failed in
`stop_first`.

## Recorded b2 result

The December 2026 loop guard benchmark report records b2 on the frozen b1 case set.

| Arm | Cases run | Passed / scored | Total tokens |
| --- | ---: | ---: | ---: |
| `baseline` | 30 | 6 / 17 | 2,281,588 |
| `guard` | 30 | 4 / 17 | 2,118,782 |
| `stop_first` | 30 | 6 / 17 | 1,650,525 |

`stop_first` retained every pass from either comparison arm. It used 27.7% fewer tokens than
`baseline` and 22.1% fewer than `guard`, matching the result summarized in PR #39.
