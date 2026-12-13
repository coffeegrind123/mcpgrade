import { describe, expect, it } from "vitest";
import { runRules } from "../src/rules/index.js";
import { S009 } from "../src/rules/schema.js";
import { checkProgRules } from "../src/rules/prog.js";
import { detectRoles } from "../src/roles.js";
import type { JsonSchema, ServerSnapshot, ToolDef } from "../src/types.js";

const s009 = (t: ToolDef) => S009.check({ source: "t", tools: [t] }).map((f) => f.toolName);
const obj = (properties: Record<string, JsonSchema>): JsonSchema => ({ type: "object", properties });

describe("S009 list tool without output size control", () => {
  it("fires on a list tool by name, by description, and by array output schema", () => {
    expect(s009({ name: "list_issues", description: "Issues in the tracker.", inputSchema: obj({}) })).toEqual(["list_issues"]);
    expect(s009({ name: "issues", description: "Returns all issues in the project.", inputSchema: obj({}) })).toEqual(["issues"]);
    expect(s009({ name: "issues2", description: "Issues.", inputSchema: obj({}), outputSchema: { type: "object", properties: { results: { type: "array" } } } }))
      .toEqual(["issues2"]);
  });

  it("passes with a size param or a stated cap", () => {
    expect(s009({ name: "list_a", description: "Issues.", inputSchema: obj({ limit: { type: "integer" } }) })).toEqual([]);
    expect(s009({ name: "list_b", description: "Issues.", inputSchema: obj({ cursor: { type: "string" } }) })).toEqual([]);
    expect(s009({ name: "list_c", description: "Issues, at most 50 per call.", inputSchema: obj({}) })).toEqual([]);
    expect(s009({ name: "list_d", description: "Issues; long results are truncated.", inputSchema: obj({}) })).toEqual([]);
  });

  it("does not read a write tool's per-input results array as a list", () => {
    const results = { type: "object", properties: { results: { type: "array" } } };
    expect(s009({ name: "add_observations", description: "Add new observations to existing entities.", inputSchema: obj({}), outputSchema: results }))
      .toEqual([]);
    expect(s009({ name: "tag_items", description: "Tag items.", inputSchema: obj({}), outputSchema: results, annotations: { readOnlyHint: false } }))
      .toEqual([]);
  });

  it("leaves non-list tools alone", () => {
    expect(s009({ name: "get_issue", description: "Fetch one issue by id. Returns its title and body.", inputSchema: obj({}) })).toEqual([]);
    expect(s009({ name: "listen", description: "Wait for an event.", inputSchema: obj({}) })).toEqual([]);
    expect(s009({ name: "create_issue", description: "Create an issue.", inputSchema: obj({}), outputSchema: { type: "object", properties: { tags: { type: "array" } } } }))
      .toEqual([]);
  });
});

const runner = (description: string, extra: Record<string, unknown> = {}): ToolDef => ({
  name: "execute",
  description,
  inputSchema: obj({ code: { type: "string", description: "JavaScript function body." }, ...extra }),
  annotations: { readOnlyHint: true },
});
const search: ToolDef = {
  name: "search_api",
  description: "Search the API for operations by keywords. Returns matching operations.",
  inputSchema: obj({ query: { type: "string", description: "Keywords." }, limit: { type: "integer", description: "Max results." } }),
  annotations: { readOnlyHint: true },
};
const prog = (s: ServerSnapshot) => checkProgRules(s, detectRoles(s)).map((f) => f.ruleId);
const BASE = "Run JavaScript; `return` gives the result. Time limit 10 s.";

describe("P010 code tool output size", () => {
  it("fires when limits are stated but not the output's", () => {
    expect(prog({ source: "t", tools: [runner(BASE), search], instructions: "Find operations with search_api, then run them with execute." })).toContain("P010");
  });

  it("passes with a stated output cap or an output param", () => {
    const i = "Find operations with search_api, then run them with execute.";
    expect(prog({ source: "t", tools: [runner(`${BASE} Output over 100 KB is truncated.`), search], instructions: i })).not.toContain("P010");
    expect(prog({ source: "t", tools: [runner(BASE, { max_output_chars: { type: "integer", description: "Cap." } }), search], instructions: i })).not.toContain("P010");
  });

  it("is not charged on top of P003", () => {
    const ids = prog({ source: "t", tools: [runner("Run JavaScript; `return` gives the result."), search], instructions: "Use search_api first." });
    expect(ids).toContain("P003");
    expect(ids).not.toContain("P010");
  });

  it("replaces S009 for a code tool in code-mode", async () => {
    const listy: ToolDef = { ...runner(BASE), name: "query", description: `${BASE} Returns all rows the program selects.` };
    const s: ServerSnapshot = { source: "t", tools: [listy, search], instructions: "Find with search_api, then run query." };
    const ids = (await runRules(s)).filter((f) => f.toolName === "query").map((f) => f.ruleId);
    expect(ids).toContain("P010");
    expect(ids).not.toContain("S009");
  });
});

describe("P011 order of work", () => {
  const capped = runner(`${BASE} Output over 100 KB is truncated.`);
  const inspect: ToolDef = { name: "inspect_op", description: "Show one operation's full signature.", inputSchema: obj({ name: { type: "string", description: "Operation." } }) };

  it("fires when the instructions name the steps out of order with no order words", () => {
    expect(prog({ source: "t", tools: [capped, search], instructions: "Tools: execute runs code; search_api finds operations." })).toContain("P011");
  });

  it("passes when the instructions give the order", () => {
    expect(prog({ source: "t", tools: [capped, search], instructions: "Find operations with search_api, then run them with execute." })).not.toContain("P011");
  });

  it("passes when the code tool's own description sends the model to search", () => {
    const pointing = runner(`${BASE} Output over 100 KB is truncated. Find operations with search_api.`);
    expect(prog({ source: "t", tools: [pointing, search], instructions: "A store API." })).not.toContain("P011");
  });

  it("asks for the inspect step when an inspect tool exists and nothing names it", () => {
    const f = checkProgRules(
      { source: "t", tools: [capped, search, inspect], instructions: "Find operations with search_api, then run them with execute." },
      detectRoles({ source: "t", tools: [capped, search, inspect] }),
    ).find((x) => x.ruleId === "P011");
    expect(f?.message).toMatch(/search_api -> inspect_op -> execute/);
  });

  it("names the runner the instructions send found operations to, not just the first code tool", () => {
    const batchTool: ToolDef = {
      name: "batch",
      description: "Run a list of steps; later steps refer to earlier results as $0.id. At most 50 steps. Nothing is rolled back.",
      inputSchema: obj({ ops: { type: "array", maxItems: 50, items: { type: "object" }, description: "Steps." } }),
      annotations: { readOnlyHint: true },
    };
    const instructions = "Find the rest with search_api. Run a known sequence with batch. execute runs page code.";
    const s = { source: "t", tools: [capped, batchTool, search, inspect], instructions };
    const f = checkProgRules(s, detectRoles(s)).find((x) => x.ruleId === "P011");
    expect(f?.message).toMatch(/search_api -> inspect_op -> batch\)/);
    expect(f?.fix).toMatch(/then run them with batch/);
  });

  it("names every runner when the instructions name none", () => {
    const batchTool: ToolDef = { name: "batch", description: "Run steps.", inputSchema: obj({ ops: { type: "array", items: { type: "object" }, description: "Steps." } }) };
    const s = { source: "t", tools: [capped, batchTool, search, inspect], instructions: "Find operations with search_api." };
    const f = checkProgRules(s, detectRoles(s)).find((x) => x.ruleId === "P011");
    expect(f?.message).toMatch(/inspect_op -> execute or batch\)/);
  });

  it("stays quiet when P005 already fired or there are no instructions", () => {
    expect(prog({ source: "t", tools: [runner(`${BASE} Output is truncated at 1 MB.`), search], instructions: "" })).not.toContain("P011");
    const ids = prog({ source: "t", tools: [runner(`${BASE} Output is truncated at 1 MB.`), search], instructions: "A store API." });
    expect(ids).toContain("P005");
    expect(ids).not.toContain("P011");
  });
});
