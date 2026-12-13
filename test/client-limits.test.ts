import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkClientRules, DEFAULT_CLIENT_LIMITS } from "../src/rules/client.js";
import { runRules } from "../src/rules/index.js";
import { loadConfig } from "../src/config.js";
import type { ServerSnapshot, ToolDef } from "../src/types.js";

const LIMIT = DEFAULT_CLIENT_LIMITS.descriptionChars;
const ids = (s: ServerSnapshot, limits = DEFAULT_CLIENT_LIMITS) => checkClientRules(s, limits).map((f) => f.ruleId);
const tool = (name: string, description: string): ToolDef => ({ name, description, inputSchema: { type: "object" } });

describe("I002 instructions past the client cut", () => {
  it("fires one past the limit, says how much is lost and where the cut lands", () => {
    const text = "a".repeat(LIMIT - 10) + "KEPT_WORDS" + "LOST";
    const f = checkClientRules({ source: "t", tools: [], instructions: text });
    expect(f.map((x) => x.ruleId)).toEqual(["I002"]);
    expect(f[0].message).toMatch(/last 4 never reach/);
    expect(f[0].message).toMatch(/KEPT_WORDS"/);
    expect(f[0].message).not.toMatch(/LOST/);
  });

  it("is quiet at and below the limit", () => {
    expect(ids({ source: "t", tools: [], instructions: "x".repeat(DEFAULT_CLIENT_LIMITS.instructionsChars) })).toEqual([]);
    expect(ids({ source: "t", tools: [], instructions: "x".repeat(DEFAULT_CLIENT_LIMITS.instructionsChars - 1) })).toEqual([]);
  });

  it("follows a configured limit", () => {
    expect(ids({ source: "t", tools: [], instructions: "x".repeat(3000) }, { ...DEFAULT_CLIENT_LIMITS, instructionsChars: 2048 })).toEqual(["I002"]);
  });
});

describe("D008 tool description past the client cut", () => {
  it("fires at limit + 1 only", () => {
    const s: ServerSnapshot = {
      source: "t",
      tools: [tool("a_under", "x".repeat(LIMIT - 1)), tool("b_at", "x".repeat(LIMIT)), tool("c_over", "x".repeat(LIMIT + 1))],
    };
    const f = checkClientRules(s);
    expect(f.map((x) => [x.ruleId, x.toolName])).toEqual([["D008", "c_over"]]);
    expect(f[0].message).toMatch(/last 1 are lost/);
  });

  it("does not count parameter descriptions, which clients do not cut", () => {
    const s: ServerSnapshot = {
      source: "t",
      tools: [{ name: "t", description: "Short.", inputSchema: { type: "object", properties: { p: { type: "string", description: "x".repeat(LIMIT * 2) } } } }],
    };
    expect(ids(s)).toEqual([]);
  });

  it("is disabled like any rule", async () => {
    const s: ServerSnapshot = { source: "t", tools: [tool("long_tool", "Long tool. ".repeat(LIMIT))] };
    expect((await runRules(s)).map((f) => f.ruleId)).toContain("D008");
    expect((await runRules(s, { disabledRules: ["D008"] })).map((f) => f.ruleId)).not.toContain("D008");
  });

  it("reads clientLimits from lint options", async () => {
    const s: ServerSnapshot = { source: "t", tools: [tool("mid_tool", "x".repeat(3000))] };
    expect((await runRules(s)).map((f) => f.ruleId)).not.toContain("D008");
    expect((await runRules(s, { clientLimits: { descriptionChars: 2048 } })).map((f) => f.ruleId)).toContain("D008");
  });
});

describe("T006 tool text past a client budget", () => {
  const limits = { ...DEFAULT_CLIENT_LIMITS, toolTextBudgetBytes: 100 };

  it("counts one copy of the instructions per tool and hides alphabetically", () => {
    // Each tool: 20 description bytes + 20 instruction bytes = 40. Budget 100 admits two.
    const s: ServerSnapshot = {
      source: "t",
      instructions: "i".repeat(20),
      tools: [tool("zeta", "d".repeat(20)), tool("alpha", "d".repeat(20)), tool("mid", "d".repeat(20))],
    };
    const f = checkClientRules(s, limits);
    expect(f.map((x) => x.ruleId)).toEqual(["T006"]);
    expect(f[0].message).toMatch(/drop 1: zeta\./);
    expect(f[0].severity).toBe("info");
  });

  it("counts UTF-8 bytes, not characters", () => {
    const s: ServerSnapshot = { source: "t", tools: [tool("a", "é".repeat(60))] };
    expect(ids(s, limits)).toEqual(["T006"]);
    expect(ids({ source: "t", tools: [tool("a", "e".repeat(60))] }, limits)).toEqual([]);
  });

  it("is quiet within budget", () => {
    expect(ids({ source: "t", tools: [tool("a", "d".repeat(50)), tool("b", "d".repeat(50))] }, limits)).toEqual([]);
  });
});

describe("clientLimits in the config", () => {
  const write = async (body: unknown) => {
    const dir = await mkdtemp(join(tmpdir(), "mcpgrade-"));
    const path = join(dir, ".mcpgraderc.json");
    await writeFile(path, JSON.stringify(body));
    return path;
  };

  it("reads valid limits", async () => {
    expect((await loadConfig(await write({ clientLimits: { descriptionChars: 2048 } }))).clientLimits).toEqual({ descriptionChars: 2048 });
  });

  it("rejects unknown keys and non-positive or fractional values", async () => {
    await expect(loadConfig(await write({ clientLimits: { descChars: 1 } }))).rejects.toThrow(/descChars is not a limit/);
    await expect(loadConfig(await write({ clientLimits: { descriptionChars: 0 } }))).rejects.toThrow(/positive whole number/);
    await expect(loadConfig(await write({ clientLimits: { descriptionChars: 1.5 } }))).rejects.toThrow(/positive whole number/);
    await expect(loadConfig(await write({ clientLimits: [] }))).rejects.toThrow(/must be an object/);
  });
});
