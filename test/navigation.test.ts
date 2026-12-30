import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { BACKGROUND_CONTEXT as ctx, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
	type AssistantMessage,
	type Conversation,
	createModels,
	createRegistry,
	defineTask,
	type EntryDraft,
	Harness,
	MemoryStorage,
	type Models,
} from "@earendil-works/pi-roam/v1/worker";
import { BranchSummary } from "../contract.ts";
import { branches, label, navigate, page, preview } from "../navigation.ts";
import { SummaryTask } from "../summary.ts";

const now = 1234;
const message = (text: string): AssistantMessage => ({
	role: "assistant",
	content: [{ type: "text", text }],
	timestamp: now,
	stopReason: "stop",
	provider: "test",
	model: "test",
	api: "openai-responses",
	usage: {
		input: 1,
		output: 2,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 3,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
});
async function setup(t: TestContext, reply: Models["completeSimple"]) {
	const registry = createRegistry();
	registry.install({ name: "local.session-tree.tasks", tasks: [SummaryTask] });
	const models = Object.assign(createModels(), {
		getModel: (provider: string, id: string) =>
			provider === "test" && id === "test" ? { id, provider, maxTokens: 4096, contextWindow: 128000 } : undefined,
		completeSimple: reply,
	});
	const h = await Harness.open(new MemoryStorage(), { models, registry }, ctx);
	t.after(() => h.close(ctx));
	const root = await h.root(ctx, { agent: { model: { provider: "test", modelId: "test" } } });
	return { h, root, source: conversationKey(root.id) };
}
const append = (c: Conversation, entry: EntryDraft) => c.commit((tx) => tx.appendEntry(c.id, entry), ctx);
const user = (c: Conversation, text: string) =>
	append(c, { kind: "pi.user", model: [{ role: "user", timestamp: now, content: text }] });
const assistant = (c: Conversation, text: string) => append(c, { kind: "pi.assistant", model: [message(text)] });
const selected: ModelChoice = {
	provider: ids.thing("test", ModelProvider),
	model: ids.model("test"),
	thinking: "high",
};
const active = () => ({ model: selected, conversations: new Map() });
const call = (c: Conversation, ...ids: string[]) => {
	const m = message("Checking files");
	m.stopReason = "toolUse";
	m.content.unshift({ type: "thinking", thinking: "PRIVATE" });
	for (const id of ids) m.content.push({ type: "toolCall", id, name: "read", arguments: { path: `${id}.md` } });
	return append(c, { kind: "pi.assistant", model: [m] });
};
const result = (c: Conversation, id: string, text: string, isError = false) =>
	append(c, {
		kind: "pi.tool-result",
		model: [
			{
				role: "toolResult",
				toolName: "read",
				toolCallId: id,
				isError,
				content: [{ type: "text", text }],
				timestamp: now,
			},
		],
	});

it("jumps after the real result even across a page break, before adding a summary and verbatim answer", async (t) => {
	let summarized = "";
	const { root, h, source } = await setup(t, async (_m, context) => {
		summarized = JSON.stringify(context);
		return message("Work after reading.");
	});
	for (let i = 0; i < 94; i++) await assistant(root, "prior");
	await user(root, "Research");
	const invocation = await call(root, "paper");
	const output = await result(root, "paper", "Actual evidence");
	await assistant(root, "Later activity");
	const tip = await assistant(root, "Final citations here.");
	const first = await page(h, root.id, 0, tip.id, ctx);
	assert.equal(first.at(-1)?.id, invocation.id);
	const [step] = await page(h, root.id, invocation.id, tip.id, ctx);
	assert.equal(step?.id, output.id);
	assert.equal(step?.role, "tool");
	assert.equal(step?.failed, false);
	assert.deepEqual(step?.includes, [invocation.id]);
	assert.match(step!.text, /read paper.md.*Actual evidence/);
	const detail = await preview(h, output.id, ctx);
	assert.match(detail, /Checking files.*paper.md.*Actual evidence/s);
	assert.doesNotMatch(detail, /PRIVATE/);
	const jump = await navigate(
		h,
		{ source, tip: tip.id, target: invocation.id, summary: { focus: "", keep: tip.id } },
		active,
		ctx,
	);
	assert.match(summarized, /Later activity/);
	assert.doesNotMatch(summarized, /Actual evidence|paper\.md|Final citations/);
	const branch = (await h.conversation(conversationId(jump.conversation), ctx))!;
	const committed = await branch.context(ctx);
	assert.deepEqual(
		committed.entries.slice(-4).map((e) => e.kind),
		["pi.assistant", "pi.tool-result", BranchSummary.kind, "pi.assistant"],
	);
	assert.deepEqual(committed.messages.at(-3), output.model?.[0]);
	assert.deepEqual(committed.messages.at(-1)?.content, tip.model?.[0]?.content);
	assert.deepEqual((await root.context(ctx)).entries.at(-1), tip);
});

it("can return from an older mid-call fork to the original result without rewriting either history", async (t) => {
	const { root, h } = await setup(t, async () => message("New summary"));
	await user(root, "Research");
	const invocation = await call(root, "paper");
	const output = await result(root, "paper", "Actual evidence");
	const original = await assistant(root, "Findings");
	// Reproduce a 0.1.0 jump with a summary but no result on this path.
	const legacy = await root.fork(invocation.id, { ownership: { kind: "ownerless" } }, ctx);
	await append(legacy, {
		kind: BranchSummary.kind,
		data: { from: original.id },
		model: [{ role: "user", content: "<branch_summary>Old summary</branch_summary>", timestamp: now }],
	});
	const kept = await assistant(legacy, "Findings");
	const before = await legacy.context(ctx);
	assert.match(JSON.stringify(before.messages), /missing_result/);
	const jumped = await navigate(
		h,
		{ source: conversationKey(legacy.id), tip: kept.id, target: output.id, summary: { focus: "", keep: kept.id } },
		active,
		ctx,
	);
	const restored = (await h.conversation(conversationId(jumped.conversation), ctx))!;
	const after = await restored.context(ctx);
	assert.deepEqual(after.messages.at(-3), output.model?.[0]);
	assert.doesNotMatch(JSON.stringify(after.messages), /missing_result|Old summary/);
	assert.deepEqual((await legacy.context(ctx)).entries, before.entries);
	assert.deepEqual((await root.context(ctx)).entries.at(-1), original);
});

it("keeps parallel calls together by ID in spite of interleaving, out-of-order results, and a real error", async (t) => {
	const { root, h, source } = await setup(t, async () => message("Unused"));
	const invocation = await call(root, "one", "two");
	const early = await result(root, "two", "not found", true);
	const between = await append(root, { kind: "note" });
	const last = await result(root, "one", "file contents");
	const tip = await assistant(root, "Done");
	const [step] = await page(h, root.id, between.id, tip.id, ctx);
	assert.deepEqual(step?.includes, [invocation.id, early.id]);
	assert.equal(step?.failed, true);
	const detail = await preview(h, last.id, ctx);
	assert.match(detail, /one\.md.*file contents.*two\.md.*\(error\) not found/s);
	assert.equal(step?.text, "read one.md → file contents · read two.md → (error) not found");
	for (const target of [invocation, early, last]) {
		const jump = await navigate(h, { source, tip: tip.id, target: target.id }, active, ctx);
		const branch = (await h.conversation(conversationId(jump.conversation), ctx))!;
		const committed = await branch.context(ctx);
		assert.equal(committed.entries.at(-1)?.id, last.id);
		assert.deepEqual(committed.messages.slice(-2), [last.model?.[0], early.model?.[0]]);
	}
	await assert.rejects(navigate(h, { source, tip: tip.id, target: between.id }, active, ctx), /incomplete/);
});

it("refuses incomplete steps instead of taking a result from another turn or sibling branch", async (t) => {
	const { root, h, source } = await setup(t, async () => message("Unused"));
	const invocation = await call(root, "x", "y");
	const partial = await result(root, "x", "only one");
	const sibling = await root.fork(partial.id, { ownership: { kind: "ownerless" } }, ctx);
	await result(sibling, "y", "different branch");
	const interleaved = await user(root, "steered");
	await call(root, "y");
	await result(root, "y", "later turn");
	const tip = await assistant(root, "Done");
	for (const target of [invocation, partial, interleaved]) {
		await assert.rejects(navigate(h, { source, tip: tip.id, target: target.id }, active, ctx), /incomplete/);
	}
	assert.equal((await branches(h, ctx)).length, 2);
});

it("takes only the abandoned suffix across sibling forks; inserts an exact text-only assistant turn after the summary", async (t) => {
	let request = "";
	const { root, h } = await setup(t, async (_m, context) => {
		request = JSON.stringify(context);
		return message("Checked the sources.");
	});
	await user(root, "shared prompt");
	const base = await assistant(root, "common answer");
	await user(root, "unrelated sibling");
	const target = await assistant(root, "sibling tip");
	const side = await root.fork(base.id, { ownership: { kind: "ownerless" } }, ctx);
	await user(side, "research question");
	const calls = message("Checking");
	calls.stopReason = "toolUse";
	calls.content.push({ type: "toolCall", id: "1", name: "read", arguments: { path: "paper.md" } });
	await append(side, { kind: "pi.assistant", model: [calls] });
	await append(side, {
		kind: "pi.tool-result",
		model: [
			{
				role: "toolResult",
				toolCallId: "1",
				toolName: "read",
				isError: false,
				content: [{ type: "text", text: "Research evidence" }],
				timestamp: now,
			},
		],
	});
	const final = message("  ## Answer\n\n```ts\nlet a = 1;\n```\n");
	final.content.unshift({ type: "thinking", thinking: "PRIVATE" });
	final.content.push({ type: "text", text: "[source](https://example.org)\n\n", textSignature: "opaque" });
	final.responseId = "do-not-replay";
	const last = await append(side, { kind: "pi.assistant", model: [final] });
	const result = await navigate(
		h,
		{
			source: conversationKey(side.id),
			tip: last.id,
			target: target.id,
			summary: { focus: "Highlight sources", keep: last.id },
		},
		active,
		ctx,
	);
	assert.match(request, /research question/);
	assert.match(request, /Research evidence/);
	assert.match(request, /Highlight sources/);
	assert.doesNotMatch(request, /PRIVATE|shared prompt|common answer|sibling|## Answer/);
	const dest = await h.conversation(conversationId(result.conversation), ctx);
	const context = await dest!.context(ctx);
	assert.deepEqual(
		context.entries.map((e) => e.kind),
		["pi.user", "pi.assistant", "pi.user", "pi.assistant", BranchSummary.kind, "pi.assistant"],
	);
	assert.deepEqual(
		context.messages.slice(-2).map((m) => m.role),
		["user", "assistant"],
	);
	assert.match(String(context.messages.at(-2)?.content), /Checked the sources/);
	const kept = context.messages.at(-1)!;
	assert.deepEqual(kept.content, [
		{ type: "text", text: "  ## Answer\n\n```ts\nlet a = 1;\n```\n" },
		{ type: "text", text: "[source](https://example.org)\n\n" },
	]);
	assert.doesNotMatch(JSON.stringify(kept), /opaque|do-not-replay|PRIVATE|toolCall/);
	assert.deepEqual((await side.context(ctx)).entries.at(-1), last);
	assert.deepEqual((await root.context(ctx)).entries.at(-1), target);
});

it("keeps the original prompt before the summary and leaves even the first tool result off the new path", async (t) => {
	let request = "";
	const { h, root, source } = await setup(t, async (_m, context) => {
		request = String(context.messages[0]?.content);
		return message("Compared the sources.");
	});
	const question = await user(root, "Research question");
	await call(root, "first-paper");
	await result(root, "first-paper", `Raw evidence ${".".repeat(8000)}`);
	const final = await assistant(root, "  ## Findings\n\nOriginal text.\n");
	const before = await root.context(ctx);
	for (const keep of [false, true]) {
		const jump = await navigate(
			h,
			{ source, tip: final.id, target: question.id, summary: { focus: "", ...(keep ? { keep: final.id } : {}) } },
			active,
			ctx,
		);
		assert.equal(jump.draft, undefined);
		assert.doesNotMatch(request, /Research question|PRIVATE/);
		assert.match(request, /first-paper\.md.*Raw evidence/s);
		assert.equal(request.includes("Original text."), !keep);
		const branch = (await h.conversation(conversationId(jump.conversation), ctx))!;
		const { entries, messages } = await branch.context(ctx);
		assert.deepEqual(entries[0], question);
		assert.deepEqual(
			entries.slice(1).map((e) => e.kind),
			[BranchSummary.kind, ...(keep ? ["pi.assistant"] : [])],
		);
		assert.deepEqual(messages[0], question.model?.[0]);
		assert.match(String(messages[1]?.content), /Compared the sources/);
		if (keep) assert.deepEqual(messages[2]?.content, final.model?.[0]?.content);
	}
	assert.deepEqual((await root.context(ctx)).entries, before.entries);
});

it("supports a plain rewind, prompt editing (including root), labels, tip resume, and summary alone", async (t) => {
	const { h, root, source } = await setup(t, async () => message("Brief summary"));
	const first = await user(root, "begin");
	const a = await assistant(root, "first answer");
	const u = await user(root, "again");
	const b = await assistant(root, "second answer");
	await label(h, a.id, " milestone ", ctx);
	const rows = await page(h, root.id, 0, b.id, ctx);
	assert.equal(rows[1]?.label, "milestone");
	await label(h, a.id, "", ctx);
	assert.equal((await page(h, root.id, 0, b.id, ctx))[1]?.label, undefined);
	for (const [target, tip, text] of [
		[first.id, 0, "begin"],
		[a.id, a.id, undefined],
		[u.id, a.id, "again"],
	] as const) {
		const result = await navigate(h, { source, tip: b.id, target }, active, ctx);
		assert.equal(result.draft?.text, text);
		assert.equal((await branches(h, ctx)).find((v) => v.conversation === result.conversation)?.tip, tip);
		const resumed = await navigate(h, { source: result.conversation, tip, target: b.id }, active, ctx);
		assert.equal(resumed.conversation, source);
	}
	const result = await navigate(h, { source, tip: b.id, target: a.id, summary: { focus: "" } }, active, ctx);
	const dest = await h.conversation(conversationId(result.conversation), ctx);
	assert.deepEqual(
		(await dest!.context(ctx)).entries.map((e) => e.kind),
		["pi.user", "pi.assistant", BranchSummary.kind],
	);
});

it("uses the composer model when resuming an old tip or editing a prompt on an already mismatched branch", async (t) => {
	const { h, root, source } = await setup(t, async () => assert.fail("No request on a plain jump"));
	const old = { provider: "old-provider", modelId: "unloaded" };
	await root.configure({ model: old, thinkingLevel: "low" }, ctx);
	const first = await user(root, "First prompt");
	const answer = await assistant(root, "First answer");
	const next = await user(root, "Next prompt");
	const tip = await assistant(root, "Next answer");
	const expectSelection = async (key: typeof source) => {
		const branch = (await h.conversation(conversationId(key), ctx))!;
		const agent = await branch.agent(ctx);
		assert.deepEqual(agent.model, { provider: "test", modelId: "test" });
		assert.equal(agent.thinkingLevel, "high");
	};
	// Editing the first prompt creates an empty conversation. Later edits fork a historical agent.
	for (const target of [first, next]) {
		const edit = await navigate(h, { source, tip: tip.id, target: target.id }, active, ctx);
		await expectSelection(edit.conversation);
	}
	assert.deepEqual((await root.agent(ctx)).model, old);
	const fork = await navigate(h, { source, tip: tip.id, target: answer.id }, active, ctx);
	const resumed = await navigate(h, { source: fork.conversation, tip: answer.id, target: tip.id }, active, ctx);
	assert.equal(resumed.conversation, source);
	await expectSelection(source);
});

it("honors a cleared choice instead of restoring an old tip's model or the session default", async (t) => {
	const { h, root, source } = await setup(t, async () => assert.fail("No model selected"));
	await root.configure({ thinkingLevel: "high" }, ctx);
	const tip = await assistant(root, "Original answer");
	const fresh = await navigate(h, { source, tip: tip.id, target: 0 }, active, ctx);
	const cleared = () => ({ model: selected, conversations: new Map([[source, { model: null }]]) });
	await navigate(h, { source: fresh.conversation, tip: 0, target: tip.id }, cleared, ctx);
	const agent = await root.agent(ctx);
	assert.equal(agent.model, undefined);
	assert.equal(agent.thinkingLevel, "off");
});

it("summarizes with the selected model and picks up a thinking-level change before jumping", async (t) => {
	const settings = active();
	settings.model = { ...selected, thinking: "low" };
	const { h, root, source } = await setup(t, async () => {
		settings.model = selected;
		return message("Summary");
	});
	await root.configure({ model: { provider: "old-provider", modelId: "unloaded" } }, ctx);
	const prompt = await user(root, "Question");
	const tip = await assistant(root, "Answer");
	const jump = await navigate(
		h,
		{ source, tip: tip.id, target: prompt.id, summary: { focus: "" } },
		() => settings,
		ctx,
	);
	const branch = (await h.conversation(conversationId(jump.conversation), ctx))!;
	assert.equal((await branch.agent(ctx)).thinkingLevel, "high");
});

it(
	"fails a pending v1 summary without disclosing the transcript to an unverified model",
	{ timeout: 5000 },
	async (t) => {
		const { h, root } = await setup(t, async () => assert.fail("No verified choice"));
		const tip = await assistant(root, "Old answer");
		// Commit a v1 task and let the installed v2 handler pick it up, as on reload.
		const previous = defineTask({
			name: SummaryTask.definition.name,
			version: 1,
			initial: () => ({ phase: "summarize" }),
			phases: { summarize: async () => assert.fail("Old handler") },
			abort: async () => assert.fail("Unexpected abort"),
		});
		const id = await root.commit(
			(tx) =>
				tx.createTask(previous, { after: 0, through: tip.id, focus: "" }, { ownership: { kind: "conversation" } }),
			ctx,
		);
		const { outcome } = (await h.waitForTask(id, ctx)).state;
		assert.equal(outcome.status, "failed");
		assert.equal(outcome.error?.message, "Choose an available model first.");
	},
);

it("edits the current prompt by branching before it, even for the first prompt", async (t) => {
	const { h, root, source } = await setup(t, async () => assert.fail("An edit must not call the model"));
	for (const text of ["First prompt", "Follow-up\nwith details"]) {
		const before = await root.context(ctx);
		const current = await user(root, text);
		const ask = { source, tip: current.id, target: current.id };
		await assert.rejects(navigate(h, { ...ask, summary: { focus: "" } }, active, ctx), /changed/);
		const jump = await navigate(h, ask, active, ctx);
		assert.deepEqual(jump.draft, { text, mentions: [] });
		const branch = (await h.conversation(conversationId(jump.conversation), ctx))!;
		assert.deepEqual((await branch.context(ctx)).entries, before.entries);
		assert.deepEqual((await root.context(ctx)).entries.at(-1), current);
		const answer = await assistant(root, "Reply");
		await assert.rejects(navigate(h, ask, active, ctx), /changed/);
		await assert.rejects(navigate(h, { source, tip: answer.id, target: answer.id }, active, ctx), /changed/);
	}
	assert.equal((await branches(h, ctx)).length, 3);
});

it("does not fork when stale, when summary generation fails, or when asked to carry an earlier answer", async (t) => {
	const { h, root, source } = await setup(t, async () => ({
		...message("bad"),
		stopReason: "error",
		errorMessage: "Offline",
	}));
	const a = await assistant(root, "old");
	const b = await assistant(root, "new");
	await assert.rejects(navigate(h, { source, tip: a.id, target: 0 }, active, ctx));
	await assert.rejects(
		navigate(h, { source, tip: b.id, target: 0, summary: { focus: "" } }, active, ctx),
		/summary failed/i,
	);
	await assert.rejects(navigate(h, { source, tip: b.id, target: 0, summary: { focus: "", keep: a.id } }, active, ctx));
	assert.equal((await branches(h, ctx)).length, 1);
});

it("bounds a multi-page summary but never truncates the preserved answer", async (t) => {
	let request = "";
	const { root, h, source } = await setup(t, async (_m, c) => {
		request = String(c.messages[0]?.content);
		return message("Compared the papers.");
	});
	await user(root, "Research question: compare the papers.");
	const body = "See [Table 1](https://example.test/1).  \n".repeat(3600);
	for (let i = 0; i < 100; i++) {
		await append(root, {
			kind: "pi.tool-result",
			model: [
				{
					role: "toolResult",
					toolCallId: String(i),
					toolName: "read",
					isError: false,
					content: [{ type: "text", text: `Paper ${i}: ${".".repeat(3000)}` }],
					timestamp: now,
				},
			],
		});
	}
	const final = await assistant(root, body);
	const earlier = await page(h, root.id, 0, final.id, ctx);
	assert.equal(earlier.length, 96);
	assert.equal((await page(h, root.id, earlier.at(-1)!.id, final.id, ctx)).at(-1)?.id, final.id);
	const result = await navigate(
		h,
		{ source, tip: final.id, target: 0, summary: { focus: "", keep: final.id } },
		active,
		ctx,
	);
	assert.match(request, /Research question/);
	assert.match(request, /omitted to fit/);
	assert.match(request, /Paper 99/);
	assert.doesNotMatch(request, /Table 1/);
	assert.ok(request.length < 121000);
	const dest = await h.conversation(conversationId(result.conversation), ctx);
	const committed = await dest!.context(ctx);
	assert.deepEqual(
		committed.entries.map((e) => e.kind),
		[BranchSummary.kind, "pi.assistant"],
	);
	assert.deepEqual(committed.messages.at(-1)?.content, [{ type: "text", text: body }]);
});

it("rejects a jump if another message arrives during the summary", { timeout: 5000 }, async (t) => {
	const running = Promise.withResolvers<void>();
	const response = Promise.withResolvers<AssistantMessage>();
	const { h, root, source } = await setup(t, async () => {
		running.resolve();
		return response.promise;
	});
	const tip = (await assistant(root, "Previous answer")).id;
	const jump = navigate(h, { source, tip, target: 0, summary: { focus: "", keep: tip } }, active, ctx);
	await running.promise;
	await user(root, "New message");
	response.resolve(message("Old summary"));
	await assert.rejects(jump, /changed/);
	assert.equal((await branches(h, ctx)).length, 1);
});

it("cancels the model request without creating a branch", { timeout: 5000 }, async (t) => {
	const controller = new AbortController();
	const running = Promise.withResolvers<void>();
	const stopped = Promise.withResolvers<void>();
	const { h, root, source } = await setup(t, async (_m, _context, options) => {
		const signal = options!.signal!;
		signal.addEventListener("abort", () => stopped.resolve(), { once: true });
		running.resolve();
		await stopped.promise;
		return { ...message(""), stopReason: "aborted" };
	});
	const tip = (await assistant(root, "Previous answer")).id;
	const jump = navigate(
		h,
		{ source, tip, target: 0, summary: { focus: "", keep: tip } },
		active,
		withAbortSignal(controller.signal, ctx),
	);
	await running.promise;
	controller.abort();
	await assert.rejects(jump);
	await stopped.promise;
	assert.equal((await branches(h, ctx)).length, 1);
});
