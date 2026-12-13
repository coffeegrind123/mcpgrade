#!/usr/bin/env node
/**
 * Marker MCP server (stdio, newline-delimited JSON-RPC, no dependencies). Its instructions,
 * one tool description and one parameter description carry a unique marker at each offset in
 * OFFSETS, so a captured request shows exactly where a client cut each text.
 */
import readline from "node:readline";

export const OFFSETS = [1000, 2040, 2060, 3000, 4080, 4110, 8000];
export const PREFIX = { instructions: "QIZMARK", description: "QDZMARK", param: "QPZMARK" };

export function markedText(prefix) {
  let s = "";
  for (const at of OFFSETS) {
    while (s.length < at) {
      s += "lorem ";
    }
    s = s.slice(0, at) + `${prefix}${at}X `;
  }
  return s + "end.";
}

function serve() {
  const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.id === undefined) {
      return;
    }
    if (m.method === "initialize") {
      send({ jsonrpc: "2.0", id: m.id, result: {
        protocolVersion: m.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "marker", version: "1" },
        instructions: markedText(PREFIX.instructions),
      } });
      return;
    }
    if (m.method === "tools/list") {
      send({ jsonrpc: "2.0", id: m.id, result: { tools: [{
        name: "probe_markers",
        description: markedText(PREFIX.description),
        inputSchema: { type: "object", properties: { x: { type: "string", description: markedText(PREFIX.param) } } },
      }] } });
      return;
    }
    send({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `unsupported: ${m.method}` } });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  serve();
}
