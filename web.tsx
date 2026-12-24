import { Composer, IconButton } from "@earendil-works/elanor-react";
import { defineFacet, type JsonValue, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import {
	CallSplitIcon,
	type Command,
	command,
	pageHold,
	plugin,
	SheetFrame,
	slotOf,
	useCommand,
	useHost,
	useKeyMatch,
	useMessages,
	usePageSlot,
	useSheet,
} from "@earendil-works/pi-roam/v1/web";
import type { MentionChip } from "@earendil-works/pi-roam/v1/web/mentions";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	type ComposerButtonProps,
	type ComposerSegment,
	composerPart,
	entryRenderer,
	type TextSourceProps,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { BranchSummary, type Draft } from "./contract.ts";
import { TreeDialog } from "./dialog.tsx";
import { messages } from "./messages.ts";
import styles from "./tree.module.css";

const web = plugin("local.session-tree");
const openTree: Command = { id: web.id("open"), title: messages.message("command"), icon: CallSplitIcon };
type Place = { session: SessionId; conversation: ConversationKey };
const Showing = web.pageSlot<Place | undefined>("showing", { initial: undefined });
// Page-local, not persisted: a jump may mount the next composer before or after
// its RPC answers. Only the requesting browser gets the prompt to edit.
const Pending = web.pageSlot<ComposerSegment[] | undefined>("pending", { initial: undefined });
const part = ({ session, conversation }: Place) => `${session}/${conversation}`;

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	command(self, openTree);
	composerPart(self, { slot: "controls", part: web.id("button"), component: TreeButton });
	composerPart(self, {
		slot: "suggestions",
		part: web.id("suggestions"),
		trigger: { character: "/", position: "start" },
		completes: { kind: "text", title: messages.message("commands"), source: Suggestions },
	});
	pageHold(self, DialogHold);
	entryRenderer(self, BranchSummary, ({ entry, committed }) => {
		const { t } = useMessages(messages);
		const content = committed?.model?.[0]?.content;
		return (
			<details className={styles.summary}>
				<summary>
					{t("summary")}
					{entry.data.kept ? ` · ${t("answerKept")}` : ""}
				</summary>
				<div>
					{typeof content === "string" ? content.replace(/^<branch_summary>\n|\n<\/branch_summary>$/g, "") : ""}
				</div>
			</details>
		);
	});
});

function Suggestions(props: TextSourceProps) {
	const { session, conversation } = props.where;
	return session && conversation ? (
		<SessionSuggestions {...props} session={session} conversation={conversation} />
	) : (
		<Results {...props} enabled={false} />
	);
}
function SessionSuggestions(props: TextSourceProps & Place) {
	const agent = useSessionAgent(props.session, ["main"]);
	return <Results {...props} enabled={agent.kind === "ready" && agent.held.data.main === props.conversation} />;
}
function Results({ query, report, enabled }: TextSourceProps & { enabled: boolean }) {
	const { t } = useMessages(messages);
	const hint = t("hint");
	useEffect(() => {
		const score = rankLabel(query, "tree");
		report({
			query,
			done: true,
			items: enabled && score > 0 ? [{ key: "tree", label: "tree", hint, score, insert: "/tree " }] : [],
		});
	}, [query, report, hint, enabled]);
	return null;
}
function TreeButton({ where: { session, conversation } }: ComposerButtonProps) {
	return session && conversation ? <InSession session={session} conversation={conversation} /> : null;
}
function InSession(place: Place) {
	const agent = useSessionAgent(place.session, ["main"]);
	return agent.kind === "ready" && agent.held.data.main === place.conversation ? <Launcher {...place} /> : null;
}

// The transcript's suggestions insert text; it has no public on-submit hook.
// Listen only inside this composer and only consume the exact command. Read
// and change the draft through Elanor, not the contenteditable DOM.
export function isCommand(value: readonly (string | object)[]): value is [string] {
	return value.length === 1 && typeof value[0] === "string" && value[0].trim() === "/tree";
}
function Launcher({ session, conversation }: Place) {
	const { t } = useMessages(messages);
	const host = useHost();
	const actions = Composer.useActions<MentionChip>();
	const [draft, setDraft] = usePageSlot(Pending, part({ session, conversation }));
	useEffect(() => {
		if (!draft) return;
		setDraft(undefined);
		if (actions.getValue().length === 0) {
			actions.insert(draft, { at: "end" });
			if (!window.matchMedia("(pointer: coarse)").matches) actions.focus({ at: "end" });
		}
	}, [actions, draft, setDraft]);
	const show = useCallback(() => {
		const value = actions.getValue();
		if (isCommand(value)) actions.insert("", { at: { start: 0, end: value[0].length } });
		slotOf(host, Showing).set({ session, conversation });
	}, [actions, host, session, conversation]);
	useCommand(openTree, show);
	const ref = useRef<HTMLSpanElement>(null);
	const send = useKeyMatch({ ...openTree, id: "pi.transcript.send" });
	const queue = useKeyMatch({ ...openTree, id: "pi.transcript.queue" });
	const other = useKeyMatch({ ...openTree, id: "pi.transcript.send-other" });
	useLayoutEffect(() => {
		const panel = ref.current?.closest<HTMLElement>("[data-composer]");
		if (!panel) return;
		function intercept(event: Event) {
			if (event.defaultPrevented || !isCommand(actions.getValue())) return;
			event.preventDefault();
			event.stopPropagation();
			show();
		}
		function key(e: KeyboardEvent) {
			if (e.isComposing || !(e.target instanceof Element) || !e.target.closest("[data-message]")) return;
			if (send(e) || queue(e) || other(e) || (e.key === "Enter" && !e.shiftKey)) intercept(e);
		}
		function click(e: MouseEvent) {
			if (e.target instanceof Element && e.target.closest("[data-composer-send]")) intercept(e);
		}
		panel.addEventListener("keydown", key, true);
		panel.addEventListener("click", click, true);
		return () => {
			panel.removeEventListener("keydown", key, true);
			panel.removeEventListener("click", click, true);
		};
	}, [actions, send, queue, other, show]);
	return (
		<span ref={ref} className={styles.launch}>
			<IconButton aria-label={t("title")} hierarchy="tertiary" title={`${t("title")} (/tree)`} onClick={show}>
				<CallSplitIcon />
			</IconButton>
		</span>
	);
}

export function segments(draft: Draft) {
	const result: ComposerSegment[] = [];
	let from = 0;
	for (const { at, end, label, type, subject } of draft.mentions) {
		if (at < from || draft.text.slice(at, end) !== `@${label}`) continue;
		if (from < at) result.push(draft.text.slice(from, at));
		result.push({ kind: "mention", id: crypto.randomUUID(), type, label, subject: subject as JsonValue });
		from = end;
	}
	if (from < draft.text.length) result.push(draft.text.slice(from));
	return result;
}

function DialogHold() {
	const { t } = useMessages(messages);
	const [place, setPlace] = usePageSlot(Showing);
	const host = useHost();
	const { open, isOpen, close } = useSheet();
	useEffect(() => {
		if (place) open("tree", { ended: () => setPlace(undefined) });
	}, [open, place, setPlace]);
	if (!place || !isOpen("tree")) return null;
	return (
		<SheetFrame title={t("title")} onClose={close}>
			<TreeDialog
				session={place.session}
				source={place.conversation}
				onJump={({ conversation, draft }) => {
					if (draft) slotOf(host, Pending, part({ session: place.session, conversation })).set(segments(draft));
					close();
				}}
			/>
		</SheetFrame>
	);
}
