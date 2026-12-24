import {
	arr,
	bool,
	int,
	method,
	obj,
	oneOf,
	opt,
	Session,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey, PlacedMention } from "@earendil-works/pi-roam/v1/harness";
import { sessionTreePlugin as plugin } from "./plugin.ts";

// 0 is the point before the first entry. Durable entry ids are session-wide and positive.
const Point = int({ min: 0 });
const Entry = int({ min: 1 });
export const LABEL_MAX = 80;
export const FOCUS_MAX = 4000;
const Label = str({ max: LABEL_MAX });
export const BranchSummary = plugin.entry<{ from: number; kept?: number }>("summary");

// A fork contributes only the entries it owns. The shared prefix ends at 'base'.
const Branch = obj({ conversation: ConversationKey, base: Point, tip: Point });
export type Branch = Static<typeof Branch>;
const Row = obj({
	id: Entry,
	role: oneOf("user", "answer", "tool", "result", "context", "system", "other", "summary"),
	text: str(),
	time: opt(int()),
	label: opt(Label),
	// The last result represents the whole step. Keep the earlier IDs for ancestry, labels and search.
	includes: opt(arr(Entry)),
	failed: opt(bool()),
});
export type Row = Static<typeof Row>;
const Jump = obj({
	source: ConversationKey,
	tip: Point,
	target: Point,
	summary: opt(obj({ focus: str({ max: FOCUS_MAX }), keep: opt(Entry) })),
});
export type Jump = Static<typeof Jump>;
const Draft = obj({ text: str(), mentions: arr(PlacedMention) });
export type Draft = Static<typeof Draft>;
export const Tree = plugin.remote("tree", {
	version: 2,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	methods: {
		branches: method(obj({}), arr(Branch)),
		page: method(obj({ conversation: ConversationKey, after: Point, through: Entry }), arr(Row)),
		preview: method(obj({ id: Entry }), str()),
		label: method(obj({ id: Entry, label: Label })),
		jump: method(Jump, obj({ conversation: ConversationKey, draft: opt(Draft) })),
	},
	ticks: { read: { gives: ["branches", "page", "preview"] }, configure: { gives: ["label", "jump"] } },
});
