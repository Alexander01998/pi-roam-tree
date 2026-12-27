import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { type Jump, type Row, Tree } from "../contract.ts";
import { TreeDialog } from "../dialog.tsx";
import web, { isCommand } from "../web.tsx";

const session = ids.session("s");
const source = ids.conversation("1");
const side = ids.conversation("2");
const rows: Row[] = [
	{ id: 2, role: "user", text: "Question" },
	{ id: 3, role: "answer", text: "Common answer" },
	{ id: 5, role: "user", text: "Research" },
	{ id: 6, role: "tool", text: "read" },
	{ id: 7, role: "tool", text: "read paper.md → pages", includes: [6], failed: false },
	{ id: 8, role: "answer", text: "The finding" },
	{ id: 9, role: "answer", text: "Other branch", label: "Return here" },
];
async function render(t: TestContext, editable: boolean, data = rows) {
	const asked: Jump[] = [];
	const page = await pageStandIns(
		{
			tree: { workspace: ids.workspace("pi"), name: "Root", kind: ids.kind("pi.things.pi") },
			serve: [
				{
					session,
					serve: (host) =>
						host.serve(
							Tree,
							() => ({
								branches: async () => [
									{ conversation: source, base: 0, tip: 8 },
									{ conversation: side, base: 3, tip: 9 },
								],
								page: async ({ conversation }) =>
									data.filter((r) => (conversation === source ? r.id < 9 : r.id === 9)),
								preview: async ({ id }) => data.find((r) => r.id === id)!.text,
								label: async () => null,
								jump: async (ask) => {
									asked.push(ask);
									return { conversation: side };
								},
							}),
							{
								admit: () =>
									constant(
										allow({ granted: editable ? (["read", "configure"] as const) : (["read"] as const) }),
									),
							},
						),
				},
			],
			builtIns: ["things", "transcript", "mentions", "preferences", "commands"],
			facets: [{ name: "local.session-tree", facet: web }],
		},
		ctx,
	);
	t.after(() => page.close(ctx));
	page.render(<TreeDialog session={session} source={source} onJump={() => {}} />);
	await page.screen.findByText("Current");
	return { ...page, asked };
}

it("filters, folds and selects a sibling with the last answer from the source branch", async (t) => {
	const { user, screen, asked } = await render(t, true);
	assert.equal(screen.queryByText(/read/), null);
	await user.click(screen.getByLabelText("Collapse branches"));
	assert.equal(screen.queryByText("Other branch"), null);
	await user.click(screen.getByLabelText("Expand branches"));
	await user.selectOptions(screen.getByRole("combobox"), "all");
	assert.ok(screen.getByText("read paper.md → pages"));
	await user.type(screen.getByRole("searchbox"), "return");
	assert.equal(screen.queryByText("The finding"), null);
	await user.click(screen.getByText("Other branch"));
	await user.click(screen.getByText("Summarize the branch you’re leaving"));
	await user.click(screen.getByText("Keep last answer verbatim"));
	assert.ok(screen.getByText("The finding"));
	await user.type(screen.getByRole("textbox", { name: "Optional focus for the summary" }), "Sources");
	await user.click(screen.getByText("Summarize & jump"));
	assert.deepEqual(asked, [{ source, tip: 8, target: 9, summary: { focus: "Sources", keep: 8 } }]);
});

it("shows a single searchable step, including an old call label, and jumps to its result with summary + answer", async (t) => {
	const { user, screen, asked } = await render(
		t,
		true,
		rows.map((r) => (r.id === 6 ? { ...r, label: "My source" } : r)),
	);
	assert.ok(screen.getByText("My source"));
	await user.selectOptions(screen.getByRole("combobox"), "all");
	assert.equal(screen.getAllByText("Tool call").length, 1);
	assert.equal(screen.queryByText("Tool result"), null);
	assert.equal(screen.queryByText("Incomplete"), null);
	await user.type(screen.getByRole("searchbox"), "#6 pages");
	await user.click(screen.getByText("read paper.md → pages"));
	assert.ok(screen.getByText(/after the saved results/));
	await user.click(screen.getByText("Summarize the branch you’re leaving"));
	await user.click(screen.getByText("Keep last answer verbatim"));
	await user.click(screen.getByText("Summarize & jump"));
	assert.deepEqual(asked, [{ source, tip: 8, target: 7, summary: { focus: "", keep: 8 } }]);
});

it("switches a prompt between editing and keeping it with a summary in the default view", async (t) => {
	const { user, screen, asked } = await render(t, true);
	await user.click(screen.getByText("Research"));
	assert.ok(screen.getByText(/composer for editing/));
	assert.ok(screen.getByText("Edit prompt"));
	const toggle = screen.getByRole("checkbox", { name: "Keep this prompt and summarize what follows" });
	await user.click(toggle);
	assert.equal(screen.queryByText(/composer for editing/), null);
	assert.ok(screen.getByText(/prompt stays in history/));
	await user.click(screen.getByText("Keep last answer verbatim"));
	assert.ok(screen.getByText("The finding"));
	await user.click(screen.getByText("Summarize & jump"));
	await user.click(toggle);
	assert.ok(screen.getByText(/composer for editing/));
	await user.click(screen.getByText("Edit prompt"));
	assert.deepEqual(asked, [
		{ source, tip: 8, target: 5, summary: { focus: "", keep: 8 } },
		{ source, tip: 8, target: 5 },
	]);
});

it("offers Edit prompt directly on the current prompt, with nothing to summarize", async (t) => {
	const { user, screen, asked } = await render(
		t,
		true,
		rows.map((r) => (r.id === 8 ? { ...r, role: "user", text: "Follow-up" } : r)),
	);
	await user.click(screen.getByText("Current"));
	assert.ok(screen.getByText(/composer for editing/));
	assert.equal(screen.queryByRole("checkbox"), null);
	await user.click(screen.getByRole("button", { name: "Edit prompt" }));
	assert.deepEqual(asked, [{ source, tip: 8, target: 8 }]);
});

it("does not offer a jump to the current answer", async (t) => {
	const { user, screen } = await render(t, true);
	await user.click(screen.getByText("Current"));
	assert.ok(screen.getByText(/already at this point/));
	assert.equal(screen.queryByText("Jump here"), null);
	assert.equal(screen.queryByText("Edit prompt"), null);
});

it("does not offer a jump on an unpaired call", async (t) => {
	const { user, screen } = await render(
		t,
		true,
		rows.filter((r) => r.id !== 7),
	);
	await user.selectOptions(screen.getByRole("combobox"), "all");
	await user.click(screen.getByText("read"));
	assert.ok(screen.getByText(/missing a call or result/));
	assert.equal(screen.queryByText("Jump here"), null);
	assert.equal(screen.queryByText("Summarize the branch you’re leaving"), null);
});

it("allows reading but not editing without Configure", async (t) => {
	const { user, screen } = await render(t, false);
	await user.click(screen.getByText("Common answer"));
	assert.ok(screen.getByText(/need Configure/));
	assert.equal(screen.queryByText("Jump here"), null);
	assert.equal(screen.queryByLabelText("Label this point"), null);
});

it("leaves prompts and chips alone unless the entire composer is the command", () => {
	assert.ok(isCommand(["/tree "]));
	for (const draft of [["/treehouse"], ["about /tree"], ["/tree path"], ["/tree", {}], []])
		assert.equal(isCommand(draft), false);
});
