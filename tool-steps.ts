import type { Cursor, EntryId, EntryRecord, ToolResultMessage, Tx } from "@earendil-works/pi-roam/v1/worker";
import type { Row } from "./contract.ts";
import { cut, describe, PREVIEW_MAX } from "./entries.ts";

// A single assistant entry may start several calls. Durable pairs by call ID up
// to the next assistant, not by adjacency, tool name, or order of completion.
type Step = { call: EntryRecord; pending: Set<string>; resultIds: EntryId[]; outputs: Map<string, ToolResultMessage> };

function boundary(entry: EntryRecord) {
	return entry.model?.[0]?.role === "assistant" || entry.head !== undefined;
}
function start(call: EntryRecord): Step | undefined {
	const m = call.model?.[0];
	if (m?.role !== "assistant") return;
	const ids = m.content.flatMap((p) => (p.type === "toolCall" ? [p.id] : []));
	if (ids.length) return { call, pending: new Set(ids), resultIds: [], outputs: new Map() };
}
function accept(step: Step | undefined, entry: EntryRecord) {
	const m = entry.model?.[0];
	if (m?.role === "toolResult" && step?.pending.delete(m.toolCallId)) {
		step.resultIds.push(entry.id);
		step.outputs.set(m.toolCallId, m);
	}
}

// Stay on this point's own branch. In particular, never borrow a result from
// a sibling that forked between a call and its result on an older /tree build.
async function* neighbors(tx: Tx, entry: EntryRecord, order: "ascending" | "descending") {
	const bounds =
		order === "ascending" ? { minEntryId: (entry.id + 1) as EntryId } : { maxEntryId: (entry.id - 1) as EntryId };
	let cursor: Cursor | undefined;
	do {
		const page = await tx.scanEntries({ conversationId: entry.conversationId, order, ...bounds }, 12, cursor);
		yield* page.items;
		cursor = page.next;
	} while (cursor);
}

/** Reconstruct just the current step, inclusive, e.g. at a page break. */
async function stepAt(tx: Tx, entry: EntryRecord) {
	if (boundary(entry)) return start(entry);
	const tail = [entry];
	for await (const prior of neighbors(tx, entry, "descending")) {
		if (boundary(prior)) {
			const step = start(prior);
			for (const result of tail.reverse()) accept(step, result);
			return step;
		}
		if (prior.model?.[0]?.role === "toolResult") tail.push(prior);
	}
}

/** Keep every raw ID on the wire, but make the final result the one selectable row. */
export async function stepRows(tx: Tx, entries: readonly EntryRecord[]) {
	const rows: Row[] = [];
	let step: Step | undefined;
	let known = false;
	for (const entry of entries) {
		if (boundary(entry)) {
			step = start(entry);
			known = true;
		} else if (entry.model?.[0]?.role === "toolResult") {
			if (known) accept(step, entry);
			else step = await stepAt(tx, entry);
			known = true;
			if (step && !step.pending.size && step.resultIds.at(-1) === entry.id) {
				rows.push({
					...describe(step.call, false, step.outputs),
					id: entry.id,
					includes: [step.call.id, ...step.resultIds.slice(0, -1)],
					failed: [...step.outputs.values()].some((output) => output.isError),
				});
				step = undefined;
				continue;
			}
		}
		rows.push(describe(entry));
	}
	return rows;
}

export async function previewText(tx: Tx, entry: EntryRecord) {
	const step = entry.model?.[0]?.role === "toolResult" ? await stepAt(tx, entry) : undefined;
	const row = step?.resultIds.at(-1) === entry.id ? describe(step.call, true, step.outputs) : describe(entry, true);
	return cut(row.text, PREVIEW_MAX);
}

/** Resolve even a raw call/early result ID before computing the shared prefix.
 * Never move past a prompt being edited or jump into an unfinished step. */
export async function safeBase(tx: Tx, entry: EntryRecord, editing: boolean): Promise<EntryRecord | undefined> {
	const step = await stepAt(tx, entry);
	const result = entry.model?.[0]?.role === "toolResult";
	if (result && step?.resultIds.at(-1) !== entry.id) return;
	if (!step?.pending.size) return entry;
	if (editing || (!result && entry.id !== step.call.id)) return;
	for await (const next of neighbors(tx, entry, "ascending")) {
		if (boundary(next)) break;
		accept(step, next);
		if (!step.pending.size) return next;
	}
}
