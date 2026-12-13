import { describe, expect, it } from "vitest";
import { isActionableError, minimalValue, misspell, runProbe } from "../src/probe.js";
import type { ServerSnapshot, ToolDef } from "../src/types.js";

describe("isActionableError", () => {
  it("accepts errors naming the parameter", () => {
    expect(isActionableError('Missing required parameter "query"', ["query"])).toBe(true);
    expect(isActionableError("Invalid type for issue_id: expected string", ["issue_id"])).toBe(true);
  });
  it("accepts schema-language errors with specifics", () => {
    expect(isActionableError("Validation failed: 'q' is required", ["query"])).toBe(true);
  });
  it("rejects generic failures", () => {
    expect(isActionableError("Internal Server Error", ["query"])).toBe(false);
    expect(isActionableError("error", ["query"])).toBe(false);
    expect(isActionableError("", ["query"])).toBe(false);
  });
});

describe("runProbe", () => {
  const snapshot: ServerSnapshot = {
    source: "test://probe",
    tools: [
      {
        name: "good_tool",
        description: "x",
        inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
      },
      {
        name: "vague_tool",
        description: "x",
        inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
      },
      {
        name: "accepts_anything",
        description: "x",
        inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
      },
      {
        name: "all_optional",
        description: "x",
        inputSchema: { type: "object", properties: { q: { type: "string" } } },
      },
    ],
  };

  const fakeCaller = {
    async callTool(name: string) {
      if (name === "good_tool") return { isError: true, text: 'Missing required parameter "q"' };
      if (name === "vague_tool") return { isError: true, text: "Internal Server Error" };
      return { isError: false, text: "did the thing with undefined!" };
    },
    async close() {},
  };

  it("grades error quality and detects non-enforced schemas, skipping all-optional tools", async () => {
    const findings = await runProbe(snapshot, fakeCaller);
    const byTool = Object.fromEntries(findings.map((f) => [f.toolName, f.ruleId]));
    expect(byTool["good_tool"]).toBeUndefined(); // actionable error → clean
    expect(byTool["vague_tool"]).toBe("C003"); // vague error
    expect(byTool["accepts_anything"]).toBe("C004"); // executed without required args
    expect(byTool["all_optional"]).toBeUndefined(); // never probed (safety)
  });
});

describe("misspell / minimalValue", () => {
  it("swaps two letters near the end, and avoids real values", () => {
    expect(misspell("markdown")).toBe("markdwon");
    expect(misspell("abc")).toBeNull();
    // "aabb" swap at i=1 gives "abab"; when that is a real value, drop a char instead.
    expect(misspell("aabb", ["abab"])).toBe("aab");
  });

  it("fills only what it can fill safely", () => {
    expect(minimalValue({ type: "boolean" })).toBe(false);
    expect(minimalValue({ type: "integer", minimum: 3 })).toBe(3);
    expect(minimalValue({ type: "string", enum: ["a", "b"] })).toBe("a");
    expect(minimalValue({ type: "string", default: "x" })).toBe("x");
    expect(minimalValue({ type: "string" })).toBeUndefined();
    expect(minimalValue({ type: "object" })).toBeUndefined();
    expect(minimalValue({ type: "array", minItems: 1 })).toBeUndefined();
  });
});

describe("runProbe near-miss (C005)", () => {
  const enumTool = (name: string, extra: Partial<ToolDef> = {}): ToolDef => ({
    name, description: "x",
    inputSchema: {
      type: "object",
      properties: { format: { type: "string", enum: ["markdown", "html"] }, verbose: { type: "boolean" } },
      required: ["format", "verbose"],
    },
    ...extra,
  });

  function recorder(answer: (name: string, args: Record<string, unknown>) => { isError?: boolean; text: string }) {
    const calls: [string, Record<string, unknown>][] = [];
    return {
      calls,
      async callTool(name: string, args: Record<string, unknown>) {
        calls.push([name, args]);
        // The {} probe (C003/C004) is answered well so it stays out of these assertions.
        if (Object.keys(args).length === 0) {
          return { isError: true, text: "format is required" };
        }
        return answer(name, args);
      },
      async close() {},
    };
  }

  it("passes when the error names the real value, warns when it does not, and C004s when accepted", async () => {
    const snap: ServerSnapshot = { source: "t", tools: [enumTool("suggests"), enumTool("silent"), enumTool("lax")] };
    const caller = recorder((name, args) => {
      if (name === "suggests") return { isError: true, text: `Unknown format "${args.format}". Did you mean "markdown"?` };
      if (name === "silent") return { isError: true, text: "Invalid input" };
      return { isError: false, text: "ok" };
    });
    const f = await runProbe(snap, caller);
    expect(f.map((x) => [x.ruleId, x.toolName])).toEqual([["C005", "silent"], ["C004", "lax"]]);
    expect(f[0].message).toMatch(/"markdwon".*without naming "markdown".*Invalid input/);
    // Other required params got schema-minimal values.
    expect(caller.calls).toContainEqual(["silent", { format: "markdwon", verbose: false }]);
  });

  it("never sends a near miss to destructive, skipped, or unfillable tools", async () => {
    const unfillable = enumTool("needs_text");
    unfillable.inputSchema!.properties!.body = { type: "string" };
    unfillable.inputSchema!.required!.push("body");
    const snap: ServerSnapshot = {
      source: "t",
      tools: [enumTool("dangerous", { annotations: { destructiveHint: true } }), enumTool("runner"), unfillable],
    };
    const caller = recorder(() => ({ isError: true, text: "nope" }));
    await runProbe(snap, caller, { skipNearMiss: ["runner"] });
    expect(caller.calls.filter(([, a]) => Object.keys(a).length > 0)).toEqual([]);
  });

  it("probes names on read-only tools only after the documented value passes a control call", async () => {
    const lookup = (name: string, example: string): ToolDef => ({
      name, description: "x", annotations: { readOnlyHint: true },
      inputSchema: { type: "object", properties: { table: { type: "string", description: `Table to describe, e.g. "${example}".` } }, required: ["table"] },
    });
    const snap: ServerSnapshot = { source: "t", tools: [lookup("good_lookup", "orders"), lookup("bad_lookup", "orders"), lookup("stale_doc", "gone_table")] };
    const caller = recorder((name, args) => {
      if (args.table === "orders") return { isError: false, text: "columns..." };
      if (name === "good_lookup") return { isError: true, text: `No table "${args.table}". Did you mean orders?` };
      return { isError: true, text: "Not found" };
    });
    const f = await runProbe(snap, caller);
    expect(f.map((x) => [x.ruleId, x.toolName])).toEqual([["C005", "bad_lookup"]]);
    // stale_doc's control failed, so its misspelling was never sent.
    expect(caller.calls.filter(([n]) => n === "stale_doc").map(([, a]) => a.table)).toEqual([undefined, "gone_table"]);
  });
});
