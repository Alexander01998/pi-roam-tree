import { type Context, defineFacet, until, withTicks } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { Tree } from "./contract.ts";
import { branches, label, navigate, page, preview, refused } from "./navigation.ts";
import { sessionTreePlugin as plugin } from "./plugin.ts";
import { SummaryTask } from "./summary.ts";

export default defineFacet((host, self) => {
	self.contribute(HarnessPlugins, [{ name: plugin.id("tasks"), tasks: [SummaryTask] }]);
	// One worker per session. Serialize jumps across people and devices as well as
	// double-clicks, but never block reads or hold a transaction over a model call.
	let jumping = false;
	host.serve(
		Tree,
		(_params, _principal, _admitted, object) => {
			const current = object.registry(SessionHarness);
			const settings = object.registry(SessionSettings);
			const open = async (ctx: Context) => (await until(current, (h) => h !== undefined && !h.closing, ctx))!;
			return {
				branches: async (_args, ctx) => branches((await open(ctx)).durable, ctx),
				page: async ({ conversation, after, through }, ctx) =>
					page((await open(ctx)).durable, conversationId(conversation), after, through, ctx),
				preview: async ({ id }, ctx) => preview((await open(ctx)).durable, id, ctx),
				label: async ({ id, label: value }, ctx) => label((await open(ctx)).durable, id, value, ctx),
				jump: async (ask, ctx) => {
					if (jumping) throw refused("running");
					jumping = true;
					try {
						const h = await open(ctx);
						await h.ready(ctx);
						const agent = h.objects && withTicks(h.objects.agent, "configure");
						if (!agent) throw refused("changed");
						const sourceSettings = () => {
							if (h.closing || agent.main.value !== ask.source) return;
							const state = settings.value;
							if (state?.known && !state.ended && state.main === ask.source) return state;
						};
						const destination = await navigate(h.durable, ask, sourceSettings, ctx);
						await agent.setMain({ conversation: destination.conversation }, ctx);
						return destination;
					} finally {
						jumping = false;
					}
				},
			};
		},
		{ admit: admitBySessionAccess(Tree) },
	);
});
