export const DEFAULT_CLIENT_LIMITS = {
    instructionsChars: 4096,
    descriptionChars: 4096,
    toolTextBudgetBytes: 65536,
};
const SHOWN_TAIL_CHARS = 60;
const SHOWN_HIDDEN_TOOLS = 8;
/** The last words before a cut, so the author sees where it lands. */
function tailBefore(text, cut) {
    const kept = text.slice(0, cut);
    return kept.slice(Math.max(0, kept.length - SHOWN_TAIL_CHARS)).replace(/\s+/g, " ").trim();
}
function bytes(s) {
    return s ? Buffer.byteLength(s, "utf8") : 0;
}
function checkInstructions(s, max) {
    const n = s.instructions?.length ?? 0;
    if (n <= max) {
        return [];
    }
    return [{
            ruleId: "I002", severity: "warn", category: "desc",
            message: `The instructions are ${n} characters; the client keeps the first ${max} (Claude Code: 4096), so the last ${n - max} never reach the model. The cut lands after "…${tailBefore(s.instructions ?? "", max)}".`,
            fix: `Front-load what a model needs before its first call and move the rest into resources or a guide; stay under ${max} characters.`,
        }];
}
function checkDescriptions(s, max) {
    const out = [];
    for (const t of s.tools) {
        const n = t.description?.length ?? 0;
        if (n <= max) {
            continue;
        }
        out.push({
            ruleId: "D008", severity: "warn", category: "desc", toolName: t.name,
            message: `"${t.name}" has a ${n}-character description; a client that loads it directly keeps ${max}, so the last ${n - max} are lost. The cut lands after "…${tailBefore(t.description ?? "", max)}".`,
            fix: "Put what it does, when to use it and what it returns first; move detail into parameter descriptions (not cut) or a resource.",
        });
    }
    return out;
}
/**
 * Models the reported behaviour: every tool costs its description plus one copy of the
 * instructions; tools are admitted in alphabetical order until the budget runs out.
 */
function checkToolTextBudget(s, budget) {
    const perTool = bytes(s.instructions);
    const ordered = [...s.tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    let used = 0;
    const hidden = [];
    for (const t of ordered) {
        used += bytes(t.description) + perTool;
        if (used > budget) {
            hidden.push(t.name);
        }
    }
    if (!hidden.length) {
        return [];
    }
    const shown = hidden.slice(0, SHOWN_HIDDEN_TOOLS).join(", ");
    const more = hidden.length > SHOWN_HIDDEN_TOOLS ? ` and ${hidden.length - SHOWN_HIDDEN_TOOLS} more` : "";
    return [{
            ruleId: "T006", severity: "info", category: "token",
            message: `Tool text totals ${used} bytes (each description plus a ${perTool}-byte copy of the instructions), past a ${budget}-byte client budget; a client that hides tools alphabetically past it would drop ${hidden.length}: ${shown}${more}.`,
            fix: "Shorten the instructions first (they are counted once per tool), then the longest descriptions; or split the server.",
        }];
}
export function checkClientRules(s, limits = DEFAULT_CLIENT_LIMITS) {
    return [
        ...checkInstructions(s, limits.instructionsChars),
        ...checkDescriptions(s, limits.descriptionChars),
        ...checkToolTextBudget(s, limits.toolTextBudgetBytes),
    ];
}
