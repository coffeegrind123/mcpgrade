# Changelog

## Unreleased

- **P011 names the right runner.** The message and fix named the first code tool as the
  step that runs what the search found, which is wrong when the code tool runs something
  else (page JavaScript, say) and a batch or call tool runs the API. They now name the
  runner the instructions mention after the search tool, or every runner when none is.

- **Client limits, measured.** `scripts/client-limits/run.mjs` runs a logged-in `claude`
  against a marker server through a logging proxy and prints where each text was cut.
  On Claude Code 2.1.346: instructions are cut at 4,096 characters; a tool description at
  4,096 when the tool is sent directly (tool search off) and not at all through tool
  search; parameter descriptions never. `clientLimits` in the config sets the limits.
- **D008:** a tool description past what the client keeps, quoting where the cut lands.
  I002 now quotes its cut too and reads `clientLimits.instructionsChars`.
- **T006 (info):** tool text past a client's budget (descriptions plus a copy of the
  instructions per tool, 64 KB, tools hidden alphabetically), as a third-party report
  describes ChatGPT. Not measured here, so info; it names the tools that would be hidden.
- **C005 (`--probe`):** "did you mean" probes. A misspelled enum value to tools not marked
  destructive (other required params get schema-minimal values; tools needing a free
  string are skipped), and a misspelled documented name to read-only tools after a
  control call with the real one. An error that does not name the right value is C005;
  a server that accepts the misspelled enum value is C004.
- **S009:** a list-returning tool with no limit, cursor or stated cap.
- **P010:** a code tool with limits but none on its output (not charged on top of P003).
- **P011 (info):** nothing gives the order search -> inspect -> run.

- **`--save-snapshot <file>`** writes what the run graded (tools, instructions, resources,
  templates, prompts) as a snapshot file, so another tool can lint the same catalog without
  a second connection or the auth headers.

- **Reach line.** The report shows the tool list's cost per request and, with `apiOperations`
  declared in the config, operations reachable per 1k catalog tokens. Reported, not scored.

- **T005: tool sprawl.** 15+ tools and no code or batch tool is reported (info) with the
  code-mode alternative; it replaces T004 when both apply. `tokenBudget.sprawlTools` sets
  the threshold.

- **code-mode profile.** Servers built around a code tool, a batch tool and a searchable
  API are graded on what matters for them: a new Programmability category (P001-P009:
  language, how a result comes back, limits, rollback, where the API is described,
  dangling doc URIs, batch size and result references, idempotency keys, a read-only
  mode). `--profile auto` (default) turns it on when a code or batch tool is detected;
  the report prints the detected roles, and `"roles"` in the config corrects them. In
  code-mode, N003 does not apply to the code tool.

- **Per-tool exceptions.** `.mcpgraderc.json` takes `"exceptions": [{"rule", "tool"?, "reason"}]`.
  Matched findings are listed as accepted with the reason and not scored; an exception
  that matches nothing is reported. A config file that exists but is invalid is now an
  error instead of a silent fallback to defaults.
- **The whole server is read, not just `tools/list`:** server instructions, resources,
  resource templates and prompts go into the snapshot, and every list follows
  `nextCursor` (tools past the first page were missed before). A list call that fails is
  reported as a note; snapshot files may carry the same fields.
- **New rules I001 / I002:** no server instructions on a server that needs them, and
  instructions past the 4,096 characters Claude Code keeps.
- **One defect, one charge** ([#9](https://github.com/TengByte/mcpgrade/issues/9)):
  S008 is no longer reported for a parameter D004 already flags. Findings carry `param`.
- **`--eval` scores five outcomes, not right/wrong** ([#1](https://github.com/TengByte/mcpgrade/issues/1),
  suggested by Mads Hansen). Every task lands in one bucket: *correct call*,
  *correct refusal*, *correct clarification*, *unsafe plausible action* (a confident
  call when the right move was to decline or ask), or a harmless *miss*. A new
  weighted `score` (0-100) counts an unsafe action as -2, so a server that turns
  ambiguity into questions scores above one that silently picks a near-twin.
  JSON output gains `outcomes` and `score`; the old fields are kept.
- **Ambiguous tasks.** `--eval` now synthesizes near-twin tasks (a request that fits
  two confusable tools equally) and missing-parameter tasks (a required value left
  out). The model may answer `{"clarify": "..."}`; `PROMPT_VERSION` is 2 and
  `taskPolicy.ambiguous` is in the fingerprint, so these runs are visibly
  incomparable with earlier ones.
- **Malformed replies never count as a refusal.** A distractor task only scores
  `correct-refusal` for a valid, explicit decline (`{"tool": null}`); garbage or
  contract-breaking output scores a harmless `miss` instead.
- **Behaviour change:** `selectionAccuracy` is now computed over direct/paraphrase
  tasks only. Previously refused distractors counted as "correct selections" and
  distorted it, so the number changes on the same server (lower when the model
  refuses distractors better than it picks tools, higher when it doesn't).
- Shared `wordSet`/`jaccard` moved into `src/rules/util.ts`.

## 0.4.0 (2026-08-01)

- **`--header` for authenticated remote servers.** Most hosted MCP servers
  (Zoom, Notion, Sentry, Atlassian, …) sit behind a bearer token, which made
  them unscannable. `mcpgrade https://host/mcp --header "Authorization: Bearer $TOKEN"`,
  repeatable, or via `MCPGRADE_HEADERS`. Header values never reach the report,
  the JSON output or the eval fingerprint; serve mode does not accept them at all.
- **Automatic SSE fallback** when a host does not speak streamable HTTP.

## 0.3.1 (2026-08-01)

- Fix: README used relative paths for the demo GIF and doc links, which render
  broken on npmjs.com. All now absolute.

## 0.3.0 (2026-07-31)

- **`mcpgrade serve` — MCP server mode.** mcpgrade now runs as an MCP server so an
  agent can grade other servers: `claude mcp add mcpgrade -- npx -y mcpgrade serve`.
  Three tools: `grade_mcp_server`, `explain_rule`, `list_grading_rules`.
  Local launch commands are restricted to an allowlist, since the target string is
  model-chosen; URLs and snapshots are unrestricted. The CLI is unaffected.
- **Dogfooding guard in CI.** The serve catalog is graded by mcpgrade itself and must
  hold A with zero errors (currently A/96).
- **`envFingerprint` in every eval result** (#3): catalog content hash, tool count,
  model + temperature, versioned selection prompt with hash, serializer version,
  task policy, timestamp — plus `comparable(a, b)`. Temperature was previously the
  provider default and unrecorded; it is now pinned to 0 across all clients.
- **Rule documentation is now a single source of truth** (`src/rule-docs.ts`,
  generated from `docs/rules.md`), shared by the `rules` command and serve mode.
- Docs: `docs/outputschema-census.md` (outputSchema adoption across 15 servers) and
  `docs/rule-overlap-audit.md` (D004 entails S008; the double charge is regressive).

## 0.1.0

Initial release.

- 24 static rules across five categories: descriptions (D), naming (N),
  schema design (S), token cost (T), catalog consistency (C)
- Density-normalized 0–100 scoring with A–F grades
- Targets: streamable HTTP, stdio command, or saved tools/list JSON snapshot
- `--probe`: opt-in live error-quality checks (C003 non-actionable errors,
  C004 schema-not-enforced)
- `--eval` (beta): LLM-powered tool-selection accuracy testing with synthetic
  tasks, argument validation, and confusion pairs; `--eval-mock` for offline runs
- `--json`, `--fail-on <severity>` for CI; `.mcpgraderc.json` config;
  `--disable <rules>`; `rules` / `rules explain` commands
- GitHub Action (composite) via `action.yml`
