# Context compaction

Long sessions overflow the model window. LocaCode does not solve that by dropping old messages
silently. It measures pressure, extracts the critical state deterministically, checks the result, and
resumes from a context pack whose full detail is in artifacts.

## Pressure

Token pressure is measured against an *effective* window:

```
effective = contextWindow - reservedOutputTokens - toolSchemaTokens - safetyMarginTokens
```

| Level | Pressure | Behaviour |
| --- | --- | --- |
| `ok` | < 0.70 | Normal |
| `warn` | ≥ 0.70 | Gauge shown; extraction planning starts |
| `compact` | ≥ 0.80 | Compact before the next request |
| `hard` | ≥ 0.90 | Refuse new large output until compaction completes |

Compaction is measured before every large read, every oversized tool output, every chat turn, and
every model switch. Those are the call sites wired through `ContextGuard`.

## Pipeline

1. **Spill.** Messages over the inline limit and every tool message are written to the artifact store
   (content-addressed) so the full text survives.
2. **Extract (deterministic).** Active task, acceptance criteria, constraints, approvals, files with
   hashes, last errors, test results, decisions, assumptions, open questions, next actions, routing
   and safety state. No model is involved in this step.
3. **Summarize.** A summarizer drafts the session brief. If a validator rejects the draft, the
   deterministic summarizer is used instead.
4. **Integrity check.** If any required critical field is missing, compaction **stops** with
   `COMPACTION_INTEGRITY`. A partial pack is never installed.
5. **Build the pack.** Sections are priority-ordered (safety 110, task 100, approvals 92,
   ProjectState 88, evidence 80, errors 74, decisions 68, next 60, summary 55, recent 45) and fitted
   to roughly 60% of the effective window for real headroom.
6. **Persist and resume.** A Markdown snapshot is written under `memory/sessions/`, the pack replaces
   the message list, and `resume()` re-validates it against the budget.

## What survives

- The active task and its acceptance criteria.
- Constraints and decided architecture.
- Approvals and their status.
- Changed files, with git hashes when available.
- The last exact errors and test results.
- Open assumptions and questions.
- Routing, mode and safety state.
- Next actions.

## What does not

Raw chat prose, superseded tool output and discarded plans. They are not lost: they are artifacts,
referenced by id from the pack.

## Customizing

`CompactionConfig` exposes the three thresholds, the reserved output tokens, the tool-schema budget,
the safety margin and the context window. `ContextManager.setConfig` applies them; the effective
window is validated so it can never go below 512 tokens.

## Testing

`tests/context.test.ts` covers thresholds, integrity and resume. `tests/compaction-stress.test.ts`
drives a long session and asserts the pack stays within budget, critical state survives, and the
no-telemetry/no-network guarantees hold.
