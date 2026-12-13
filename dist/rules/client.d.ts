import type { Finding, ServerSnapshot } from "../types.js";
/**
 * What a client keeps of the text a server sends. Measured, not taken from docs: a stdio server
 * carried unique markers at known offsets and a logging proxy captured the Messages API bodies
 * (scripts/client-limits/). Limits move between client versions, so each is a config value.
 *
 *   Claude Code 2.1.346          tool search on (default)   tool search off
 *   server instructions          cut at 4096                cut at 4096
 *   tool description             whole (via ToolSearch)     cut at 4096
 *   parameter description        whole                      whole
 */
export interface ClientLimits {
    /** I002: characters of server instructions a client keeps. */
    instructionsChars: number;
    /** D008: characters of a tool description a client keeps when the tool is loaded directly. */
    descriptionChars: number;
    /**
     * T006: bytes of tool text a client accepts before hiding tools. Unmeasured: from a third-party
     * report of ChatGPT (each description plus a copy of the instructions, tools hidden
     * alphabetically past 64 KB).
     */
    toolTextBudgetBytes: number;
}
export declare const DEFAULT_CLIENT_LIMITS: ClientLimits;
export declare function checkClientRules(s: ServerSnapshot, limits?: ClientLimits): Finding[];
