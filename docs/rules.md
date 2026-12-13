# mcpgrade Rules Reference

Every rule links to its rationale. Disagree? Open an issue — the ruleset is
opinionated by design, and disputes make it better. Disable any rule with
`--disable <ID>` or in `.mcpgraderc.json`.

Severities: **error** (breaks agents) · **warn** (degrades agents) · **info** (polish).

References used throughout: [MCP spec — tools](https://modelcontextprotocol.io/specification),
[Anthropic tool-use best practices](https://docs.claude.com/en/docs/build-with-claude/tool-use),
JSON Schema draft-07.

---

## D — Descriptions (weight 30%)

### D001 · error · Tool is missing a description
The description is the model's *only* semantic signal for tool selection —
the name alone forces guessing.
**Bad:** `{"name": "gc_run"}` **Good:** `"Run garbage collection on the cache. Use when memory alerts fire. Returns bytes freed."`

### D002 · error · Description too short (<30 chars)
"Gets a user." tells the model nothing about *when* to prefer this tool over
`get_users`. A useful description answers: what it does, when to use it, what
it returns.

### D004 · error · Parameter missing a description
The dominant failure in the ecosystem (132/134 errors in one popular server).
Type systems know `url: string`; models need *which* URL, format, constraints.
zod users: add `.describe()`. **Bad:** `"url": {"type":"string"}`
**Good:** `"url": {"type":"string","description":"Full page URL incl. protocol, e.g. https://example.com/pricing"}`

### D005 · warn · Placeholder / dev-leftover text
`TODO`, `TBD`, `lorem`, `my tool` in production descriptions — ships every week.

### D006 · warn · Nearly identical descriptions across tools
If two descriptions are >85% similar, the model picks between them at random.
State explicitly when to use one vs. the other.

### D007 · info · Description doesn't state the return value
Models plan multi-step calls based on what a tool yields; say what comes back.


### D008 · warn · Tool description longer than the client keeps
Claude Code 2.1.346, when it sends a tool directly (tool search off), keeps the
first 4,096 characters of its description and appends `… [truncated]`; with
tool search on (the default) the description arrives whole in the search
result. Parameter descriptions are never cut. The finding quotes the last words
that survive. **Fix:** put what the tool does, when to use it and what it
returns first; move detail into parameter descriptions or a resource.
`clientLimits.descriptionChars` sets the limit.

## N — Naming (weight 15%)

### N001 · warn · Mixed naming conventions
`get_user` + `createInvoice` in one catalog reads as two half-finished APIs;
consistency helps models generalize. snake_case is the de-facto MCP standard.

### N002 · error · Confusable tool names (edit distance ≤2)
`get_user` vs `get_users` is the classic. Models mix these up measurably —
put the distinguishing concept in the name: `get_user_by_id` / `list_users`.

### N003 · warn · Generic verb with no object
`process`, `handle`, `run`, `execute` — verbs without objects tell the model
nothing. Use verb_object: `search_issues`, `create_invoice`.

### N004 · info · Name and description semantically disjoint
If no meaningful token of the name appears in the description, one of the two
is misleading.

## S — Schema design (weight 30%)

### S001 · error · Missing input schema
Even zero-arg tools must declare `{"type":"object","properties":{}}` — an
absent schema makes argument construction pure guesswork.

### S002 · error · Parameter has no type
Untyped params get strings, numbers, or hallucinated objects at random.

### S003 · warn · No `required` array
Without it, the model must guess which params are optional. Declare it even
when empty — that's information too.

### S004 · warn · Overly permissive schema
`additionalProperties: true` or a bare `type: object` invites the model to
invent arguments. Close the schema; declare everything.

### S005 · warn · Enum candidates not enumerated
"must be one of: active, inactive" in prose is a constraint the model can
violate. `"enum": ["active","inactive"]` is one it can't.

### S006 · warn · Schema nested >3 levels
Argument accuracy drops with nesting depth. Flatten or split the tool.

### S007 · warn · More than 8 parameters
Same story: past ~8 params, argument quality degrades. Split the tool or
group related params into one described object.

### S008 · info · Complex parameter without example
For object/array params, one example in `examples` or an "e.g." in the
description measurably improves argument construction. Not reported for a
parameter D004 already flags: one undocumented parameter is one defect, and
D004's fix asks for the example too.


### S009 · warn · List tool has no output size control
A tool that returns a list (named `list_*`, `search_*`, `find_*`, `query*`; a
description that says it returns all/matching rows, results or records; or an
array output schema on a tool that does not write) and takes no `limit`,
`max_*`, `page_size`, `top_k`, `cursor`, `offset` or `page`, and does not say
how much comes back. One large result floods the context and the model cannot
ask for less. A code tool is graded by P010 instead in code-mode. **Fix:** a
`limit` with a default, or a cursor, and say what truncation looks like: "At
most 20 rows by default; a truncated result says so and gives next_cursor."

## I — Server instructions (scored under Descriptions)

Instructions come back from `initialize` and clients put them in the system
prompt. A snapshot file without an `instructions` field is not graded on these.

### I001 · warn · No server instructions
A server with 5 or more tools, or any resources, templates or prompts, that
sends no instructions leaves the model to guess where to start and how the parts
fit together; most clients never surface resources or prompts on their own.
**Fix:** return instructions: where to start, the usual workflow, and where the
API and docs live.

### I002 · warn · Instructions longer than the client keeps
Claude Code keeps the first 4,096 characters of a server's instructions
(measured on 2.1.346, tool search on and off) and appends `… [truncated]`; the
rest never reaches the model. The finding quotes where the cut lands.
**Fix:** front-load what a model needs before its first call and move the rest
into resources or a guide. `clientLimits.instructionsChars` sets the limit.

## T — Token cost (weight 15%)

### T001 · error · Catalog total >8k tokens
Agents pay your entire tools/list *on every request*. 8k tokens of schemas is
a tax on every user message. Budget configurable via `.mcpgraderc.json`.

### T002 · warn · Single tool >1.2k tokens
One bloated schema usually means boilerplate descriptions or over-nested
structures.

### T003 · warn · Repeated boilerplate across descriptions
The same 40+ char preamble in every description multiplies token cost for
zero information gain.

### T004 · info · More than 25 tools in one server
Big catalogs dilute selection accuracy and burn tokens. Split by domain, or
gate rare tools behind a mode.

### T005 · info · 15+ tools and no code or batch tool
Every capability is its own tool, paid for on every request, and multi-step
work takes one call per step. Reported instead of T004 when both apply.
**Fix:** expose the API to a code tool (or a batch tool) plus a search tool and
keep only the entry points as tools, or split the server by domain.
`tokenBudget.sprawlTools` sets the threshold.


### T006 · info · Tool text past a client's budget
A third-party report says ChatGPT counts every tool's description plus a copy
of the server instructions against a 64 KB budget and hides the tools past it,
alphabetically, without saying so. Not measured by mcpgrade, so it is info.
The finding names the tools that would be hidden. **Fix:** shorten the
instructions first (counted once per tool), then the longest descriptions.
`clientLimits.toolTextBudgetBytes` sets the budget.

## C — Consistency (weight 10%)

### C001 · warn · Tools with heavily overlapping functionality
Two tools whose descriptions share >75% of their vocabulary compete for the
same intents; the model picks randomly. Merge, or cross-reference ("for X,
use tool_b instead").

### C002 · info · Mixed languages across descriptions
Some tools described in English, others in another language biases selection.

### C003 · warn · Non-actionable error messages (`--probe`)
Probed live: called with deliberately invalid args (an empty object where
required params exist — a correct server rejects at validation, so no side
effects). "Internal Server Error" strands the model; "Missing required
parameter 'query'" lets it self-correct in one turn.

### C004 · error · Schema not enforced (`--probe`)
The server *accepted* a call missing all required arguments. Declared
`required` that isn't enforced is worse than none — the model trusts it.

---


### C005 · warn · No "did you mean" for a near-miss value (`--probe`)
A model that misspells a value self-corrects in one turn when the error names
the right one. Two probes, each sending one misspelled value (one adjacent
swap: `markdown` → `markdwon`):

- **enum:** to a tool not marked `destructiveHint` and not a code or batch
  tool. Other required params get schema-minimal values (first enum value,
  `false`, the minimum, `[]`, a default); a tool with a required free string
  or object is skipped, so nothing is sent blind. A server that *accepts* the
  misspelled value is reported as C004 (enum not enforced).
- **name:** to a `readOnlyHint` tool, on a name-like param (`name`, `table`,
  `reference`, `method`, `path`, ...) whose examples, default or "e.g." give a
  real value. The real value is sent first as a control; only if it works is
  the misspelling sent.

The finding quotes the error. **Fix:** 'Unknown format "markdwon". Did you mean
"markdown"?'

## P — Programmability (code-mode profile, weight 20%)

A code-first server gives the model a few tools and a way to write programs or
batches against its API. These rules check that the model is told enough to get
a program right on the first try. They run only in the **code-mode** profile:
`--profile code-mode`, or `auto` (the default) when the server has a code or a
batch tool. Detection reads parameter names and descriptions:

- **code tool:** a string parameter named `code`, `script`, `source`, `program`,
  a language name, and the like;
- **batch tool:** an array-of-objects parameter named `ops`, `operations`,
  `actions`, `commands`, `steps`, `requests`, `calls`, or any such array on a
  tool whose name contains "batch";
- **search tool:** a `query`-style string parameter on a tool that searches the
  API, operations, functions or docs;
- **API docs:** resources and templates with a TypeScript, JSON Schema, OpenAPI,
  YAML or Markdown type, or an API/schema/docs name.

The report prints what it found. `"roles": {"<tool>": "code" | "batch" |
"search" | "none"}` in `.mcpgraderc.json` corrects it. In code-mode the
category weights become: descriptions 25%, naming 10%, schema 25%, token cost
10%, consistency 10%, programmability 20%. Programmability is normalised by the
number of code, batch and search tools, not by the whole catalog, and N003 does
not apply to the code tool (a generic verb is the convention there).

### P001 · error · Code tool never names its language
A model that has to guess between JavaScript and Python writes the wrong one.
**Fix:** name the language and its flavour, e.g. "a JavaScript function body".

### P002 · warn · Code tool does not say how a result comes back
`return`, the last expression, `print`, stdout: each runtime differs, and a
program whose value is silently dropped looks like a failure.
**Fix:** "`return` gives the result (any JSON); console.log is captured".

### P003 · warn · Code tool states no limits
Without time, memory or output limits the model cannot size a program, and a
killed program reads as a bug. **Fix:** state the limits and what happens at
them, or expose them as parameters (`timeout_ms`).

### P004 · warn · Writing code/batch tool does not say what a failure leaves
After a failure halfway, the model has to know whether to retry the whole thing
or repair partial changes. **Fix:** say whether it rolls back (all-or-nothing).

### P005 · warn · Nothing points at the API
The code or batch tool, or the server instructions, must name where the API is
described: a search tool, or a documentation URI. **Fix:** "Find operations
with search_api; the typed API is at docs://api/{area}.d.ts".

### P006 · warn · Documentation URI that matches no listed resource
A URI in a code/batch tool description or the instructions that no resource or
template matches is a dead end. **Fix:** list the resource, or correct the URI.

### P007 · warn · Batch tool does not state its size limit or result references
**Fix:** set `maxItems` (or state the most operations per call) and say how a
later operation refers to an earlier result, e.g. `"$0.id"`.

### P008 · info · Writing code/batch tool takes no idempotency key
A retried call after a timeout may apply twice. **Fix:** accept an operation id
and return the first result when it repeats.

### P009 · info · Code tool has no read-only mode
Without one, even a pure read needs write access and an approval. **Fix:**
`read_only` (or a dry run) that refuses writes, or a separate read-only tool.


### P010 · warn · Code tool does not say how large a result can be
The code tool states limits (so P003 is quiet) but none on its output: a
program that returns a whole table floods the context. Not charged when P003
already fired. **Fix:** state the cap and what truncation looks like ("output
over 100 KB is truncated and says so"), or take `max_output_chars`.

### P011 · info · Nothing gives the order to work in
A code-first server with a search tool should tell the model to look before it
runs: search, then (when an inspect/describe/schema tool exists) inspect, then
the code or batch tool. Passes when the instructions name the steps in order
or with order words (first, then, before), or when the code or batch tool's own
description sends the model to the search tool and names the inspect tool. Not
reported when P005 fired or the server sends no instructions.
**Fix:** "Find operations with search_api, check one with inspect_op, then run
them with execute."

## Client limits

I002, D008 and T006 grade against what a client keeps, which changes between
client versions. Defaults are measured on Claude Code 2.1.346 (T006's is from a
third-party report). Override them in `.mcpgraderc.json`:

```json
{ "clientLimits": { "instructionsChars": 4096, "descriptionChars": 4096, "toolTextBudgetBytes": 65536 } }
```

To re-measure: `node scripts/client-limits/run.mjs` runs a logged-in `claude`
against a marker server through a local logging proxy and prints where each
text was cut, with tool search on and off.

## Reach (reported, not scored)

The report shows what the tool list costs on every request. With
`"apiOperations": <n>` in `.mcpgraderc.json` (how many operations the API offers
through its code, batch and search tools) it also shows operations per 1k
catalog tokens: how much a code-first server reaches for what it costs. mcpgrade
cannot count the operations itself without calling the server's tools, so the
number is declared and labelled as such.

## Exceptions

When a rule does not fit a tool's design, say so in `.mcpgraderc.json` instead
of disabling the rule for every tool:

```json
{ "exceptions": [{ "rule": "S007", "tool": "look", "reason": "one view tool by design" }] }
```

`tool` is optional (omit it to cover the whole server); `reason` is required.
Matched findings are listed as accepted, with the reason, and not scored; an
exception that matches nothing is reported as stale.

## Scoring

Findings are weighted (error 10 / warn 4 / info 1) and **density-normalized**
by tool count: 3 broken tools out of 3 is an F; 3 out of 30 is a dent.
Category scores combine with the weights above into 0–100 and A–F
(A ≥90, B ≥80, C ≥70, D ≥60, F <60).
