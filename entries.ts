import { inputAuthor, inputMentions, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { ChatEntry } from "@earendil-works/pi-roam/v1/sessions";
import {
	AssistantEntry,
	type AssistantMessage,
	CompactionEntry,
	type EntryRecord,
	type Message,
	ResetEntry,
	type ToolCall,
	type ToolResultMessage,
} from "@earendil-works/pi-roam/v1/worker";
import { BranchSummary, type Draft, type Row } from "./contract.ts";

// Match the transcript's text rendering. Never turn thinking, image bytes, signatures or
// mention expansion blocks into text, including in the model's summarization request.
function words(content: Readonly<Message["content"]>): string {
	if (typeof content === "string") return content;
	return content.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("\n\n");
}

export function answer(entry: EntryRecord): AssistantMessage | undefined {
	const m = entry.model?.[0];
	if (
		!AssistantEntry.is(entry) ||
		m?.role !== "assistant" ||
		m.stopReason !== "stop" ||
		m.content.some((p) => p.type === "toolCall")
	)
		return;
	return m.content.some((p) => p.type === "text" && p.text.trim()) ? m : undefined;
}

// Construct the replay from an allowlist, not a spread of the provider response. No
// request was made for this answer on the new branch, so don't recount the old spend.
export function replay(m: AssistantMessage, timestamp: number): AssistantMessage {
	return {
		role: "assistant",
		api: m.api,
		provider: m.provider,
		model: m.model,
		timestamp,
		stopReason: "stop",
		content: m.content.flatMap((p) => (p.type === "text" ? [{ type: "text" as const, text: p.text }] : [])),
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
	};
}

function inputText(entry: EntryRecord, content: Extract<Message, { role: "user" }>["content"]) {
	return words(typeof content !== "string" && inputAuthor(entry) ? saidParts(content, entry) : content);
}

export function prompt(entry: EntryRecord): Draft | undefined {
	const m = entry.model?.[0];
	if (m?.role !== "user" || BranchSummary.is(entry) || CompactionEntry.is(entry) || ResetEntry.is(entry)) return;
	// A subagent report, a webhook and an inter-agent message aren’t prompts to re-send as a person.
	const author = inputAuthor(entry);
	if (author && author.kind !== "person") return;
	return {
		text: inputText(entry, m.content),
		mentions: inputMentions(entry).map(({ at, end, label, subject, type }) => ({ at, end, label, subject, type })),
	};
}

export const PREVIEW_MAX = 64000;
const SNIPPET_MAX = 360;

export function cut(text: string, max: number): string {
	if (text.length <= max) return text;
	return `${text.slice(0, max - 1).toWellFormed()}…`;
}

// Use the original order of the calls in both views, even when two calls to
// the same tool finished in reverse order. Raw summary input has no outputs map.
function toolText(
	message: AssistantMessage,
	calls: ToolCall[],
	detail: boolean,
	outputs?: ReadonlyMap<string, ToolResultMessage>,
) {
	const note = detail ? words(message.content) : "";
	const intro = outputs ? cut(note, 8000) : note;
	const available = detail ? PREVIEW_MAX - intro.length : SNIPPET_MAX;
	const budget = Math.max(12, Math.floor(available / calls.length) - 6);
	const pairs = calls.map((c) => {
		let name = c.name;
		if (detail) name += ` ${JSON.stringify(c.arguments)}`;
		else {
			const arg = Object.values(c.arguments).find((v) => typeof v === "string" && v.trim());
			if (typeof arg === "string") name += ` ${cut(arg, 100)}`;
		}
		const result = outputs?.get(c.id);
		if (!result) return name;
		// Reserve space for the result even if the arguments are huge.
		const request = cut(name, Math.floor(budget / 2));
		const body = words(result.content);
		const output = `${result.isError ? "(error) " : ""}${detail ? body : body.replace(/\s+/gu, " ").trim()}`;
		return `${request}${detail ? "\n" : " "}→ ${cut(output, budget - request.length)}`;
	});
	return detail ? [intro, ...pairs].filter(Boolean).join("\n\n") : pairs.join(" · ");
}

export function describe(entry: EntryRecord, detail = false, outputs?: ReadonlyMap<string, ToolResultMessage>): Row {
	const m = entry.model?.[0];
	const row = (role: Row["role"], text: string): Row => ({
		id: entry.id,
		role,
		text: detail ? text : cut(text.replace(/\s+/gu, " ").trim(), SNIPPET_MAX),
		...(m ? { time: m.timestamp } : {}),
	});
	if (BranchSummary.is(entry))
		return row("summary", words(m?.content ?? "").replace(/^<branch_summary>\n|\n<\/branch_summary>$/g, ""));
	if (CompactionEntry.is(entry) || ResetEntry.is(entry))
		return row("context", words(m?.content ?? "") || "Context reset");
	if (ChatEntry.is(entry)) return row("other", entry.data.said);
	if (!m) return row("other", entry.kind);
	switch (m.role) {
		case "user": {
			const author = inputAuthor(entry);
			return row(author && author.kind !== "person" ? "other" : "user", inputText(entry, m.content));
		}
		case "assistant": {
			if (answer(entry)) return row("answer", words(m.content));
			const calls = m.content.filter((p) => p.type === "toolCall");
			if (!calls.length) return row("other", words(m.content) || m.stopReason);
			return row("tool", toolText(m, calls, detail, outputs));
		}
		case "toolResult":
			return row("result", `${m.toolName}${m.isError ? " (error)" : ""}: ${words(m.content)}`);
		case "system":
			return row("system", "Prompt and tool update");
	}
}
