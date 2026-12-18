# Loop guard benchmark protocol

Compare the two existing benchmark arms with the proposed first-confirmed-loop arm. The comparison
asks whether stopping earlier saves tokens and which cases, if any, lose a pass.

| Arm | Loop guard behavior |
| --- | --- |
| `baseline` | Guard off. |
| `guard` (redirect-first) | Redirect at the first confirmed loop and stop at the next confirmed loop. |
| `stop_first` (proposed first-confirmed-loop) | Use the same detector as `guard` and stop at the first confirmed loop, before issuing a redirect. |

## Match cases and run conditions

Use the frozen b1 case manifest (20 regression cases and 10 capability cases). For each case, run
each arm once in a fresh sandbox checkout at the case's recorded base commit. Keep the case ID,
task text, OpenCode version, and model route the same across arms. Disable escalation and model
fallover in every arm. Give each run the same limit of 60 steps and 30 minutes, and rotate the order
of the arms across cases.

## Score and compare

Record one row per case and arm with the case ID, arm name, and OpenCode's input and output token
counts. Run the same case checks offline against the changes left in each checkout, including changes
left by an early stop. Record `pass: true` if the checks pass and `pass: false` if they fail. Leave
`pass` unset when the case has no runnable check.

- **Passes.** For each arm, report the number of passes and the number of scored cases. Only rows
  with a Boolean verdict count as scored.
- **Tokens.** Sum input and output tokens across all rows in each arm, including unscored cases.
  Exclude cache-read counts. Flag missing counts before interpreting differences. Compare the
  proposed arm's total with each existing arm's total on the matched case set.
- **Lost passes.** Match rows by case ID. For each existing arm, list each lost case where that
  arm passed and `stop_first` failed. A missing or unscored row leaves that case unevaluated for
  the pair.
