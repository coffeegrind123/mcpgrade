#!/usr/bin/env node
/**
 * Measures what Claude Code keeps of a server's instructions, tool descriptions and parameter
 * descriptions. Runs `claude -p` against server.mjs with ANTHROPIC_BASE_URL pointed at a local
 * logging proxy, then reads the captured Messages API bodies: the highest marker present in each
 * field gives the cut, and a "[truncated]" suffix confirms it.
 *
 * Two runs: tool search on (the default: tools are deferred and their schema arrives in a
 * ToolSearch result) and off (ENABLE_TOOL_SEARCH=false: tools are sent directly).
 *
 * Usage: node scripts/client-limits/run.mjs
 * Needs a logged-in `claude` on PATH; each run is one short request. The captured bodies hold
 * your system prompt, so they go to a temp dir that is deleted afterwards.
 */
import http from "node:http";
import https from "node:https";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { OFFSETS, PREFIX } from "./server.mjs";

const UPSTREAM = "api.anthropic.com";
const CLAUDE_TIMEOUT_MS = 300_000;
const here = dirname(fileURLToPath(import.meta.url));

function startProxy(bodies) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      bodies.push(body.toString("utf8"));
      const headers = { ...req.headers, host: UPSTREAM };
      delete headers["accept-encoding"];
      const up = https.request({ host: UPSTREAM, path: req.url, method: req.method, headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      });
      up.on("error", (e) => {
        res.writeHead(502);
        res.end(String(e));
      });
      up.end(body);
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

/** Highest marker offset present, and whether the text ends in a truncation notice. */
function cutOf(text, prefix) {
  const seen = OFFSETS.filter((at) => text.includes(`${prefix}${at}X`));
  if (!seen.length) {
    return "absent";
  }
  const last = seen[seen.length - 1];
  if (last === OFFSETS[OFFSETS.length - 1]) {
    return "whole";
  }
  const next = OFFSETS[OFFSETS.indexOf(last) + 1];
  const i = text.indexOf(`${prefix}${last}X`);
  const tail = text.slice(i, i + 200);
  const kept = last + tail.search(/…|\.\.\.|\[truncated\]/);
  const note = /\[truncated\]/.test(tail) ? " +[truncated]" : "";
  return `cut in ${last}..${next}${kept > last ? ` (at ${kept})` : ""}${note}`;
}

function measure(bodies) {
  const all = bodies.join("\n");
  // Bodies are JSON: decode escapes so offsets count characters, not \u sequences.
  const decoded = bodies.map((b) => {
    try {
      return JSON.stringify(JSON.parse(b), null, 0).replace(/\\n/g, "\n").replace(/\\u2026/g, "…").replace(/\\"/g, '"');
    } catch {
      return b;
    }
  }).join("\n");
  return {
    instructions: cutOf(decoded, PREFIX.instructions),
    description: cutOf(decoded, PREFIX.description),
    param: cutOf(decoded, PREFIX.param),
    requests: bodies.length,
    bytes: all.length,
  };
}

async function run(label, env) {
  const bodies = [];
  const proxy = await startProxy(bodies);
  const dir = mkdtempSync(join(tmpdir(), "client-limits-"));
  try {
    const config = join(dir, "mcp.json");
    writeFileSync(config, JSON.stringify({ mcpServers: { marker: { command: process.execPath, args: [join(here, "server.mjs")] } } }));
    const prompt = "Load the probe_markers tool schema if it is deferred, without calling the tool. Then reply: done";
    // Async on purpose: a sync spawn would block the event loop the proxy runs on.
    const r = await new Promise((resolve, reject) => {
      const child = spawn("claude", ["-p", "--strict-mcp-config", "--mcp-config", config, "--", prompt], {
        env: { ...process.env, ...env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${proxy.address().port}` },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (d) => { output += d; });
      child.stderr.on("data", (d) => { output += d; });
      const timer = setTimeout(() => child.kill(), CLAUDE_TIMEOUT_MS);
      child.on("error", reject);
      child.on("close", (status) => {
        clearTimeout(timer);
        resolve({ status, output });
      });
    });
    if (r.status !== 0) {
      throw new Error(`claude exited ${r.status}: ${r.output.slice(0, 400)}`);
    }
    return { label, ...measure(bodies) };
  } finally {
    proxy.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const version = spawnSync("claude", ["--version"], { encoding: "utf8" }).stdout.trim();
console.log(`client: ${version}; markers at ${OFFSETS.join(", ")}`);
const results = [
  await run("tool search on", {}),
  await run("tool search off", { ENABLE_TOOL_SEARCH: "false" }),
];
console.table(results);
