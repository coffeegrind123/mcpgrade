import type { Finding, JsonSchema, ServerSnapshot, ToolDef } from "./types.js";

/**
 * C003 — live probe: call tools with deliberately invalid arguments (an empty
 * object where required params exist) and grade the error message quality.
 * A correct server rejects at schema validation, so no side effects occur.
 *
 * Safety: opt-in via --probe. Only tools with ≥1 required param are probed
 * (sending {} to an all-optional tool could trigger a real execution).
 */

/** Is this error message actionable for a model — does it say WHAT is wrong? */
export function isActionableError(message: string, requiredParams: string[]): boolean {
  if (!message || message.length < 8) return false;
  const lower = message.toLowerCase();
  // Names a concrete parameter?
  if (requiredParams.some((p) => lower.includes(p.toLowerCase()))) return true;
  // Speaks schema-validation language with specifics?
  if (/(required|missing|expected|must (be|have|provide)|invalid (type|value|argument|param))/i.test(message)
      && /["'`\w]{3,}/.test(message)) {
    // Reject pure generic failures
    if (/^(internal|unknown|unexpected)? ?(server )?error\.?$/i.test(message.trim())) return false;
    return true;
  }
  return false;
}

function probeTargets(tools: ToolDef[], limit: number): ToolDef[] {
  return tools
    .filter((t) => (t.inputSchema?.required?.length ?? 0) > 0)
    .slice(0, limit);
}

export interface ProbeCaller {
  callTool(name: string, args: Record<string, unknown>): Promise<{ isError?: boolean; text: string }>;
  close(): Promise<void>;
}

export async function makeStdioCaller(command: string): Promise<ProbeCaller> {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const [cmd, ...args] = command.split(/\s+/);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([, v]) => v !== undefined),
  ) as Record<string, string>;
  const client = new Client({ name: "mcpgrade-probe", version: "0.1.0" });
  await client.connect(new StdioClientTransport({ command: cmd, args, env }));
  return {
    async callTool(name, callArgs) {
      try {
        const res = await client.callTool({ name, arguments: callArgs });
        const text = (res.content as { type: string; text?: string }[] | undefined)
          ?.filter((c) => c.type === "text")
          .map((c) => c.text)
          .join("\n") ?? "";
        return { isError: Boolean(res.isError), text };
      } catch (err) {
        // Protocol-level rejection (e.g. schema validation) arrives as an error
        return { isError: true, text: err instanceof Error ? err.message : String(err) };
      }
    },
    close: () => client.close(),
  };
}

/**
 * C005 — near-miss probes. A model that misspells a value should be told the right one. Each
 * probe sends one deliberately wrong value; the verdict needs the error to name the real value.
 *
 *   enum    a misspelled enum value (one adjacent swap) to a tool not marked destructive and not
 *           a code or batch tool. Every other required param gets a schema-minimal value; a tool
 *           whose other required params cannot be filled that way (free strings, objects) is
 *           skipped, so nothing is sent blind. A server that ACCEPTS the value is reported as C004.
 *   name    a misspelled name to a read-only tool (readOnlyHint: true), taken from the param's
 *           examples, default, or an "e.g." in its description. The correct value is sent first
 *           as a control: only if it succeeds is the misspelling a fair test.
 */
const NAME_PARAM = /^(name|tool|tool_name|method|operation|op|reference|ref|entity|model|table|member|resource|path)$/i;
const EXAMPLE_IN_TEXT = /\b(?:e\.g\.|for example|example:|such as)\s*[:,]?\s*[`'"]?([A-Za-z_][\w.:/-]{3,})/gi;
const MIN_PROBE_VALUE_CHARS = 4;
const SHOWN_ERROR_CHARS = 120;

/** One adjacent swap near the end ("markdown" -> "markdwon"), or a dropped char when the swap is a no-op. */
export function misspell(value: string, avoid: string[] = []): string | null {
  if (value.length < MIN_PROBE_VALUE_CHARS) {
    return null;
  }
  const i = value.length - 3;
  const swapped = value.slice(0, i) + value[i + 1] + value[i] + value.slice(i + 2);
  const dropped = value.slice(0, i + 1) + value.slice(i + 2);
  const taken = new Set([value, ...avoid].map((v) => v.toLowerCase()));
  for (const candidate of [swapped, dropped]) {
    if (!taken.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return null;
}

function types(p: JsonSchema): string[] {
  return Array.isArray(p.type) ? p.type : p.type ? [p.type] : [];
}

/** The least surprising valid value for a param, or undefined when none can be chosen safely. */
export function minimalValue(p: JsonSchema): unknown {
  if (p.const !== undefined) {
    return p.const;
  }
  if (p.enum?.length) {
    return p.enum[0];
  }
  if (p.default !== undefined) {
    return p.default;
  }
  const t = types(p);
  if (t.includes("boolean")) {
    return false;
  }
  if (t.includes("integer") || t.includes("number")) {
    const min = typeof p.minimum === "number" ? p.minimum : typeof p.exclusiveMinimum === "number" ? p.exclusiveMinimum + 1 : 0;
    const max = typeof p.maximum === "number" ? p.maximum : undefined;
    return max !== undefined && min > max ? undefined : min;
  }
  if (t.includes("array") && !(typeof p.minItems === "number" && p.minItems > 0)) {
    return [];
  }
  return undefined;
}

/** Schema-minimal values for every required param except `skip`; null if any cannot be filled. */
function fillRequired(tool: ToolDef, skip: string): Record<string, unknown> | null {
  const props = tool.inputSchema?.properties ?? {};
  const args: Record<string, unknown> = {};
  for (const name of tool.inputSchema?.required ?? []) {
    if (name === skip) {
      continue;
    }
    const p = props[name];
    const v = p ? minimalValue(p) : undefined;
    if (v === undefined) {
      return null;
    }
    args[name] = v;
  }
  return args;
}

function knownNames(p: JsonSchema): string[] {
  const found: string[] = [];
  for (const e of Array.isArray(p.examples) ? p.examples : []) {
    if (typeof e === "string") {
      found.push(e);
    }
  }
  if (typeof p.default === "string") {
    found.push(p.default);
  }
  for (const m of (p.description ?? "").matchAll(EXAMPLE_IN_TEXT)) {
    found.push(m[1].replace(/[.,;:]+$/, ""));
  }
  return found.filter((v) => v.length >= MIN_PROBE_VALUE_CHARS);
}

function mentions(text: string, value: string): boolean {
  return text.toLowerCase().includes(value.toLowerCase());
}

function quote(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > SHOWN_ERROR_CHARS ? `${flat.slice(0, SHOWN_ERROR_CHARS)}…` : flat;
}

interface NearMiss {
  tool: ToolDef;
  param: string;
  right: string;
  wrong: string;
  base: Record<string, unknown>;
  kind: "enum" | "name";
}

function enumTargets(tools: ToolDef[], skip: Set<string>, limit: number): NearMiss[] {
  const out: NearMiss[] = [];
  for (const tool of tools) {
    if (out.length >= limit) {
      break;
    }
    if (skip.has(tool.name) || tool.annotations?.destructiveHint === true) {
      continue;
    }
    for (const [param, p] of Object.entries(tool.inputSchema?.properties ?? {})) {
      const values = (p.enum ?? []).filter((v): v is string => typeof v === "string");
      const right = values.find((v) => v.length >= MIN_PROBE_VALUE_CHARS);
      const wrong = right ? misspell(right, values) : null;
      const base = fillRequired(tool, param);
      if (right && wrong && base) {
        out.push({ tool, param, right, wrong, base, kind: "enum" });
        break;
      }
    }
  }
  return out;
}

function nameTargets(tools: ToolDef[], skip: Set<string>, limit: number): NearMiss[] {
  const out: NearMiss[] = [];
  for (const tool of tools) {
    if (out.length >= limit) {
      break;
    }
    if (skip.has(tool.name) || tool.annotations?.readOnlyHint !== true) {
      continue;
    }
    for (const [param, p] of Object.entries(tool.inputSchema?.properties ?? {})) {
      if (!NAME_PARAM.test(param) || !types(p).includes("string") || p.enum) {
        continue;
      }
      const right = knownNames(p)[0];
      const wrong = right ? misspell(right) : null;
      const base = fillRequired(tool, param);
      if (right && wrong && base) {
        out.push({ tool, param, right, wrong, base, kind: "name" });
        break;
      }
    }
  }
  return out;
}

async function probeNearMiss(target: NearMiss, caller: ProbeCaller): Promise<Finding | null> {
  const { tool, param, right, wrong, base, kind } = target;
  if (kind === "name") {
    const control = await caller.callTool(tool.name, { ...base, [param]: right });
    if (control.isError) {
      return null; // the documented value does not work either: no fair test
    }
  }
  const res = await caller.callTool(tool.name, { ...base, [param]: wrong });
  if (!res.isError) {
    if (kind === "enum") {
      return {
        ruleId: "C004", severity: "error", category: "consist", toolName: tool.name, param,
        message: `"${tool.name}" ACCEPTED "${wrong}" for "${param}", which is not one of its enum values — the enum is not enforced.`,
        fix: "Validate enum params against the declared values and reject anything else, naming the closest valid value.",
      };
    }
    return null; // a read-only lookup that returns something for a near miss may have corrected it
  }
  if (mentions(res.text, right)) {
    return null;
  }
  const what = kind === "enum" ? "enum value" : "name";
  return {
    ruleId: "C005", severity: "warn", category: "consist", toolName: tool.name, param,
    message: `"${tool.name}" rejected the ${what} "${wrong}" for "${param}" without naming "${right}": "${quote(res.text)}".`,
    fix: kind === "enum"
      ? `List the valid values or the closest one in the error, e.g. 'Unknown ${param} "${wrong}". Did you mean "${right}"?'.`
      : `On an unknown ${param}, name the closest existing ones, e.g. 'No ${param} "${wrong}". Did you mean "${right}"?'.`,
  };
}

export interface ProbeOptions {
  /** Max tools per probe kind. */
  limit?: number;
  /** Tools never sent a near-miss value (code and batch tools: their input is a program or op list). */
  skipNearMiss?: string[];
}

export async function runProbe(
  snapshot: ServerSnapshot,
  caller: ProbeCaller,
  opts: ProbeOptions = {},
): Promise<Finding[]> {
  const limit = opts.limit ?? 5;
  const findings: Finding[] = [];
  for (const tool of probeTargets(snapshot.tools, limit)) {
    const required = tool.inputSchema?.required ?? [];
    const res = await caller.callTool(tool.name, {});
    if (!res.isError) {
      findings.push({
        ruleId: "C004", severity: "error", category: "consist", toolName: tool.name,
        message: `"${tool.name}" ACCEPTED a call with all ${required.length} required argument(s) missing — schema is not enforced.`,
        fix: "Validate arguments against the declared schema before executing; declared 'required' must actually be required.",
      });
      continue;
    }
    if (!isActionableError(res.text, required)) {
      findings.push({
        ruleId: "C003", severity: "warn", category: "consist", toolName: tool.name,
        message: `"${tool.name}" rejects invalid calls with a non-actionable error ("${res.text.slice(0, 80)}") — the model cannot self-correct.`,
        fix: "Return errors that name the missing/invalid parameter and the expected format.",
      });
    }
  }
  const skip = new Set(opts.skipNearMiss ?? []);
  for (const target of [...enumTargets(snapshot.tools, skip, limit), ...nameTargets(snapshot.tools, skip, limit)]) {
    const f = await probeNearMiss(target, caller);
    if (f) {
      findings.push(f);
    }
  }
  return findings;
}
