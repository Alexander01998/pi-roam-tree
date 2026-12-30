import assert from "node:assert/strict";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	callAnswer,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	TEST_MODEL_PROVIDER,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
it(
	"runs /tree, summarizes to an answer, tool step and prompt, switches providers, resumes a tip and edits a prompt",
	{ skip: BROWSER_SKIP, timeout: 85000 },
	async (t) => {
		// Test a clean plugin folder outside the built-in plugins under node_modules.
		const copy = await mkdtemp(join(tmpdir(), "session-tree-"));
		await cp(ROOT, copy, { recursive: true, filter: (path) => !["node_modules", ".git"].includes(basename(path)) });
		t.after(() => rm(copy, { recursive: true, force: true }));
		const page = await openPage({ plugins: [copy, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP }, ctx);
		const { server, as, browser: b } = page;
		t.after(async () => {
			await page.close(ctx);
			assert.deepEqual(b.errors, []);
			assert.deepEqual(server.errors, []);
		});
		const pi = await server.host.root(async (c) => (await c.get(Things, {})).pi({}, c), ctx);
		const provider = await testModelProvider(
			server,
			{
				workspace: pi,
				by: as,
				script: [
					"Initial answer.",
					"Verbatim research product.",
					"Continued from the preserved answer.",
					callAnswer("codemode", { code: "return 60 * 77;" }),
					"Computed answer.",
					"Response after the tool jump.",
					callAnswer("codemode", { code: 'return "Raw paper contents";' }),
					"Findings from the paper.",
				],
			},
			ctx,
		);
		const alternate = await testModelProvider(
			server,
			{ workspace: pi, by: as, name: "Alternate", script: ["Alternate provider answered."] },
			ctx,
		);
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		const { workspace } = await server.host.root(
			async (c) =>
				makeWorkspace(
					await c.get(Things, {}),
					SessionWorkspace,
					{ workspace: pi, name: "Test tree", input: { model }, by: { kind: "person", person: as.person } },
					c,
				),
			ctx,
		);
		await page.open(`/w/${pi}/${workspace}?view=pi.transcript.session`);
		const shots = process.env.PI_TREE_SHOTS;
		const shot = async (name: string) => {
			if (shots) await b.screenshot(join(shots, `roam-tree-${name}.png`));
		};
		const field = "[data-message]";
		const launcher = '[aria-label="Session tree"]';
		const sheet = "[data-sheet-frame]";
		const has = (text: string) => `document.body.innerText.includes(${JSON.stringify(text)})`;
		const press = async (text: string) => {
			const button = `[...document.querySelectorAll('${sheet} button')].find(el=>el.innerText.trim()===${JSON.stringify(text)})`;
			await b.wait(button);
			await b.evaluate(`(${button}).click()`);
		};
		await b.wait(`document.querySelector('${launcher}')`);
		await b.type(field, "Original prompt");
		await b.enter();
		await b.wait(has("Initial answer."));
		await b.type(field, "Research question");
		await b.enter();
		await b.wait(has("Verbatim research product."));
		await b.type(field, "/tree");
		await b.wait(`document.querySelector('[data-suggestion="tree"]')`);
		await b.enter();
		await b.wait(`document.querySelectorAll('[data-point]').length>=5`);
		await b.settled(sheet);
		await shot("list");
		assert.ok(
			await b.evaluate(
				`getComputedStyle(document.querySelector('[data-cursor]')).backgroundColor !== 'rgba(0, 0, 0, 0)'`,
			),
		);
		const initial = `[...document.querySelectorAll('[data-point]')].find(el=>el.innerText.includes('Initial answer.'))`;
		await b.evaluate(`(${initial}).click()`);
		await b.click(`${sheet} input[type=checkbox]`);
		await b.click(`${sheet} input[type=checkbox]:not(:checked)`);
		await shot("keep");
		await press("Summarize & jump");
		await b.wait(`${has("Original answer follows")} && !document.querySelector('${sheet}')`);
		await b.wait(has("Verbatim research product."));
		assert.ok(
			await b.evaluate(
				`document.body.innerText.indexOf("Original answer follows") < document.body.innerText.indexOf("Verbatim research product.")`,
			),
		);
		assert.equal(await b.evaluate(has("Research question")), false);
		await b.size(PHONE);
		// The same /tree command also works with the phone's send button.
		await b.type(field, "/tree");
		await b.click("[data-composer-send]");
		await b.wait(`document.querySelector('[data-point][aria-current]')`);
		await b.settled(sheet);
		await shot("mobile");
		await press("Close");
		await b.wait(`!document.querySelector('${sheet}')`);
		// The faux provider selects its response by the number of assistant messages
		// it receives. The replay must reach the next model, not just the screen.
		await b.type(field, "Continue.");
		await b.click("[data-composer-send]");
		await b.wait(has("Continued from the preserved answer."));
		// A real successful call must still have its result after jumping with a summary.
		await b.type(field, "Calculate something.");
		await b.click("[data-composer-send]");
		await b.wait(has("Computed answer."));
		await b.click(launcher);
		await b.wait(`document.querySelector('[data-point][aria-current]')`);
		await b.evaluate(
			`{const el=document.querySelector('${sheet} select');el.value='all';el.dispatchEvent(new Event('change',{bubbles:true}));}`,
		);
		const calls = `[...document.querySelectorAll('[data-point]')].filter(el=>el.innerText.includes('Tool call'))`;
		await b.wait(`${calls}.length===1`);
		assert.equal(await b.evaluate(has("Tool result")), false);
		assert.match(await b.evaluate<string>(`${calls}[0].innerText`), /codemode.*4620/s);
		await b.evaluate(`${calls}[0].click()`);
		await b.wait(`${has("return 60 * 77;")} && ${has("4620")}`);
		await shot("tool");
		await b.click(`${sheet} input[type=checkbox]`);
		await b.click(`${sheet} input[type=checkbox]:not(:checked)`);
		await press("Summarize & jump");
		await b.wait(
			`!document.querySelector('${sheet}') && document.body.innerText.split('Original answer follows').length===3 && ${has("Computed answer.")}`,
		);
		assert.equal(await b.evaluate(has("Interrupted")), false);
		await b.type(field, "Still there?");
		await b.click("[data-composer-send]");
		await b.wait(has("Response after the tool jump."));
		// Compact a research turn straight from its prompt in the default view.
		await b.type(field, "Read the paper.");
		await b.click("[data-composer-send]");
		await b.wait(has("Findings from the paper."));
		await b.click(launcher);
		await b.wait(`document.querySelector('[data-point][aria-current]')`);
		await b.evaluate(
			`[...document.querySelectorAll('[data-point]')].find(el=>el.innerText.includes('Read the paper.')).click()`,
		);
		await b.click(`${sheet} input[type=checkbox]`);
		await b.click(`${sheet} input[type=checkbox]:not(:checked)`);
		await shot("prompt");
		await press("Summarize & jump");
		await b.wait(
			`!document.querySelector('${sheet}') && document.body.innerText.split('Original answer follows').length===4 && ${has("Findings from the paper.")}`,
		);
		const transcript = await b.evaluate<string>("document.body.innerText");
		const prompt = transcript.indexOf("Read the paper.");
		const summary = transcript.lastIndexOf("Branch summary · Original answer follows");
		const answer = transcript.indexOf("Findings from the paper.");
		assert.ok(prompt >= 0 && prompt < summary && summary < answer);
		assert.doesNotMatch(transcript.slice(prompt, answer), /Ran a script|Raw paper contents|Interrupted/);
		assert.equal(await b.evaluate(`document.querySelector('${field}').innerText.trim()`), "");
		// Switch providers before resuming the original branch. The picker alone
		// isn't proof: the edited prompt must reach the newly selected provider.
		await b.click("[data-providers-model-trigger]");
		await b.click(`[data-providers-group="${alternate}"] [data-providers-model="faux-thinking"]`);
		await b.wait(`document.querySelector('[data-providers-model-trigger]')?.innerText.includes('faux-thinking')`);
		await b.click(launcher);
		await b.wait(`document.querySelector('[data-point][aria-current]')`);
		await b.evaluate(
			`[...document.querySelectorAll('[data-point]')].find(el=>el.innerText.includes('Verbatim research product.')&&!el.hasAttribute('aria-current')).click()`,
		);
		await press("Jump here");
		await b.wait(`${has("Research question")} && !document.querySelector('${sheet}')`);
		await b.click(launcher);
		await b.wait(`document.querySelector('[data-point][aria-current]')`);
		await b.evaluate(
			`[...document.querySelectorAll('[data-point]')].find(el=>el.innerText.includes('Research question')).click()`,
		);
		await press("Edit prompt");
		await b.wait(`document.querySelector('${field}')?.innerText.trim()==='Research question'`);
		await b.click("[data-composer-send]");
		await b.wait(`${has("Alternate provider answered.")} || ${has("Verbatim research product.")}`);
		assert.equal(await b.evaluate(has("Alternate provider answered.")), true);
	},
);
