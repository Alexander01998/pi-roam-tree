import { type Context, epochNow, invalid } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	AssistantEntry,
	type ConversationId,
	type Cursor,
	configure,
	defineDoc,
	type EntryId,
	type Harness,
	InboxDoc,
	LiveDoc,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import type { KnownSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { type Branch, BranchSummary, type Jump } from "./contract.ts";
import { answer, prompt, replay } from "./entries.ts";
import { messages } from "./messages.ts";
import { sessionTreePlugin as plugin } from "./plugin.ts";
import { summarize } from "./summary.ts";
import { previewText, safeBase, stepRows } from "./tool-steps.ts";

// Labels belong to entry IDs, not to whichever fork happened to show them.
const Labels = defineDoc<{ labels: Record<string, string> }>({
	kind: plugin.id("labels"),
	version: 1,
	scope: "session",
	initial: () => ({ labels: {} }),
	checkpointWhen: () => true,
});

export function refused(reason: "busy" | "changed" | "empty" | "missing" | "running" | "incomplete") {
	return invalid("args", `Session tree: ${reason}`, { message: messages.message(reason) });
}

async function topLevel(tx: Tx, id: ConversationId) {
	const conversation = await tx.conversation(id);
	if (!conversation || conversation.owner) throw refused("missing");
	return conversation;
}
async function point(tx: Tx, id: number) {
	const entry = await tx.entry(id as EntryId);
	if (!entry) throw refused("missing");
	await topLevel(tx, entry.conversationId);
	return entry;
}

export function branches(harness: Harness, ctx: Context) {
	return harness.commit(async (tx) => {
		const result: Branch[] = [];
		let cursor: Cursor | undefined;
		do {
			const page = await tx.scanConversations({}, 128, cursor);
			for (const c of page.items)
				if (!c.owner) {
					result.push({
						conversation: conversationKey(c.id),
						base: c.parent?.at ?? 0,
						tip: (await tx.latestEntryId(c.id)) ?? 0,
					});
				}
			cursor = page.next;
		} while (cursor);
		return result;
	}, ctx);
}

// Short, bounded reads. Never send provider payloads, tool results, or the whole
// conversation to the page just to draw a line in the tree.
export async function page(harness: Harness, id: ConversationId, after: number, through: number, ctx: Context) {
	const saved = await harness.snapshot(Labels, ctx);
	return harness.commit(async (tx) => {
		const c = await topLevel(tx, id);
		if (after < (c.parent?.at ?? 0)) throw refused("missing");
		const rows = await tx.scanEntries(
			{ conversationId: id, minEntryId: (after + 1) as EntryId, maxEntryId: through as EntryId, order: "ascending" },
			96,
		);
		return (await stepRows(tx, rows.items)).map((row) => {
			const label = saved?.labels[row.id];
			return label ? { ...row, label } : row;
		});
	}, ctx);
}
export function preview(harness: Harness, id: number, ctx: Context) {
	return harness.commit(async (tx) => previewText(tx, await point(tx, id)), ctx);
}
export function label(harness: Harness, id: number, value: string, ctx: Context) {
	return harness.commit(async (tx) => {
		await point(tx, id);
		const doc = await tx.doc(Labels);
		if (value.trim()) doc.labels[id] = value.trim();
		else delete doc.labels[id];
		return null;
	}, ctx);
}

async function idle(tx: Tx, id: ConversationId) {
	const live = await tx.doc(LiveDoc, id);
	if (live.run || live.compactions?.length || (await tx.doc(InboxDoc, id)).items.length) throw refused("busy");
}

// A fork is a sequence of inclusive cutoffs. The first shared conversation on the
// way back to the root, at the smaller of its two cutoffs, ends the common prefix.
async function common(tx: Tx, source: ConversationId, tip: number, target: ConversationId, at: number) {
	const path = new Map<ConversationId, number>();
	for (;;) {
		path.set(source, tip);
		const { parent } = await topLevel(tx, source);
		if (!parent) break;
		source = parent.conversationId;
		tip = Math.min(tip, parent.at);
	}
	for (;;) {
		const end = path.get(target);
		if (end !== undefined) return Math.min(end, at);
		const { parent } = await topLevel(tx, target);
		if (!parent) return 0;
		target = parent.conversationId;
		at = Math.min(at, parent.at);
	}
}

async function checkSource(tx: Tx, source: ConversationId, tip: number) {
	await topLevel(tx, source);
	if (((await tx.latestEntryId(source)) ?? 0) !== tip) throw refused("changed");
	await idle(tx, source);
}

type Choices = Pick<KnownSettings, "model" | "conversations">;

// Match Roam's composer for a main conversation: its own choice (including an
// explicit clear), otherwise the session's. A historical pi.agent is not a choice.
function selection(settings: Choices, key: ConversationKey) {
	const own = settings.conversations.get(key)?.model;
	const choice = own === undefined ? settings.model : own;
	return {
		model: choice && { provider: choice.provider, modelId: choice.model },
		thinkingLevel: choice?.thinking ?? null,
	};
}

/** Prepare a native, ownerless conversation. Caller promotes it only after this succeeds. */
export async function navigate(harness: Harness, ask: Jump, current: () => Choices | undefined, ctx: Context) {
	const source = conversationId(ask.source);
	const check = () => {
		ctx.abortSignal?.throwIfAborted();
		const settings = current();
		if (!settings) throw refused("changed");
		return settings;
	};
	check();
	const plan = await harness.commit(async (tx) => {
		await checkSource(tx, source, ask.tip);
		const selected = ask.target ? await point(tx, ask.target) : undefined;
		// A summary follows the selected entry, even for a prompt. Only a plain jump
		// edits a prompt, branching before it and returning a composer draft.
		const draft = selected && !ask.summary ? prompt(selected) : undefined;
		if (!draft && ask.target === ask.tip) throw refused("changed");
		// Use the actual preceding entry, not id-1: subagents share the ID space.
		const cutoff =
			selected && draft
				? (
						await tx.scanEntries(
							{
								conversationId: selected.conversationId,
								maxEntryId: (selected.id - 1) as EntryId,
								order: "descending",
							},
							1,
						)
					).items[0]
				: selected;
		const base = cutoff && (await safeBase(tx, cutoff, !!draft));
		if (cutoff && !base) throw refused("incomplete");
		if (!draft && base?.id === ask.tip) throw refused("changed");
		const after = base ? await common(tx, source, ask.tip, base.conversationId, base.id) : 0;
		if (ask.summary && after === ask.tip) throw refused("empty");
		return { draft, base, after };
	}, ctx);
	const settings = check();
	const summary = ask.summary
		? await summarize(
				harness,
				source,
				{ ...ask.summary, after: plan.after, through: ask.tip, model: selection(settings, ask.source).model },
				ctx,
			)
		: undefined;
	const { base, draft } = plan;
	const keep = ask.summary?.keep;
	check();
	const destination = await harness.commit(async (tx) => {
		// Summarization is outside the transaction. Don't strand a new message or a
		// running turn by switching from a now stale snapshot.
		await checkSource(tx, source, ask.tip);
		check();
		// setMain doesn't replace an existing Durable model. Re-read the choice
		// after any summary and apply it before the destination can receive a send.
		const prepare = async (id: ConversationId) => {
			const key = conversationKey(id);
			await configure(tx, id, selection(check(), key));
			check();
			return key;
		};
		if (base && !draft && !summary && (await tx.latestEntryId(base.conversationId)) === base.id) {
			await idle(tx, base.conversationId);
			return prepare(base.conversationId); // An existing tip: resume it, including its draft.
		}
		const preserved = keep ? answer(await point(tx, keep)) : undefined;
		if (keep && !preserved) throw refused("changed");
		const options = { ownership: { kind: "ownerless" as const } };
		const fork = base
			? await tx.forkConversation(base.conversationId, base.id, options)
			: await tx.createConversation(options);
		if (summary) {
			const timestamp = epochNow();
			// Not a compaction head: the destination's history must stay in context.
			await tx.appendEntry(BranchSummary, fork.id, {
				data: { from: ask.tip, ...(keep ? { kept: keep } : {}) },
				model: [{ role: "user", content: `<branch_summary>\n${summary}\n</branch_summary>`, timestamp }],
			});
			if (preserved) await tx.appendEntry(AssistantEntry, fork.id, { model: [replay(preserved, timestamp)] });
		}
		return prepare(fork.id);
	}, ctx);
	check();
	return { conversation: destination, ...(draft ? { draft } : {}) };
}
