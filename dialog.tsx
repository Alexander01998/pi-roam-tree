import { Button, IconButton } from "@earendil-works/elanor-react";
import { type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ArrowBackIcon,
	CallSplitIcon,
	CheckIcon,
	ChevronRightIcon,
	ErrorLine,
	ExpandMoreIcon,
	KeepIcon,
	RefreshIcon,
	SearchIcon,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Draft, FOCUS_MAX, LABEL_MAX, Tree } from "./contract.ts";
import { messages } from "./messages.ts";
import styles from "./tree.module.css";
import {
	departure,
	type Editor,
	type Filter,
	filters,
	type Line,
	lines,
	loadTree,
	type Model,
	type Point,
	type Reader,
} from "./tree.ts";

type Destination = { conversation: ConversationKey; draft?: Draft };
type Props = { session: SessionId; source: ConversationKey; onJump: (destination: Destination) => void };
type Ready = Props & { read: Reader; edit?: Editor };

export function TreeDialog(props: Props) {
	const hold = useHeld(Tree, { session: props.session }, []);
	const { t } = useMessages(messages);
	if (hold.kind === "loading") return <output>{t("loading")}</output>;
	if (hold.kind !== "ready" || !hold.held.can.read)
		return <ErrorLine text={hold.kind === "failed" ? hold.error : t("unavailable")} />;
	return <Loaded {...props} read={hold.held.can.read} edit={hold.held.can.configure} />;
}

function Loaded(props: Ready) {
	const { source, read } = props;
	const { t } = useMessages(messages);
	const [version, refresh] = useState(0);
	const [model, setModel] = useState<Model>();
	const [problem, setProblem] = useState<string>();
	const { overlap } = useAction(read);
	// biome-ignore lint/correctness/useExhaustiveDependencies: version requests a new snapshot
	useEffect(() => {
		const controller = new AbortController();
		setProblem(undefined);
		setModel(undefined);
		void overlap((ctx) => loadTree(read, source, withAbortSignal(controller.signal, ctx))).then((result) => {
			if (controller.signal.aborted) return;
			if (result.kind === "done") setModel(result.value);
			else setProblem(result.error);
		});
		return () => controller.abort();
	}, [overlap, read, source, version]);
	const reload = () => refresh((n) => n + 1);
	if (problem)
		return (
			<>
				<ErrorLine text={problem} />
				<Button hierarchy="secondary" onClick={reload}>
					{t("refresh")}
				</Button>
			</>
		);
	if (!model) return <output>{t("loading")}</output>;
	function saveLabel(point: Point, label: string) {
		const points = new Map(model!.points);
		points.set(point.id, { ...point, label });
		setModel({ ...model!, points });
	}
	return <Browser {...props} model={model} reload={reload} saveLabel={saveLabel} />;
}

type BrowserProps = Ready & { model: Model; reload: () => void; saveLabel: (point: Point, label: string) => void };

function Browser(props: BrowserProps) {
	const { model, reload } = props;
	const { t } = useMessages(messages);
	const [filter, setFilter] = useState<Filter>("messages");
	const [search, setSearch] = useState("");
	const [folded, setFolded] = useState(new Set<number>());
	const [selected, select] = useState<number>();
	const [cursor, setCursor] = useState(model.tip);
	const rows = useMemo(() => lines(model, filter, search, folded), [model, filter, search, folded]);
	const index = Math.max(
		0,
		rows.findIndex((r) => r.point.id === cursor),
	);
	const here = rows[index]?.point;
	const current = useRef<HTMLButtonElement>(null);
	const list = useRef<HTMLDivElement>(null);
	const query = useRef<HTMLInputElement>(null);
	useLayoutEffect(() => {
		if (!window.matchMedia("(pointer: coarse)").matches) query.current?.focus({ preventScroll: true });
	}, []);
	const restore = useRef(false);
	useLayoutEffect(() => {
		if (selected !== undefined || !here) return;
		if (restore.current) {
			current.current?.focus({ preventScroll: true });
			restore.current = false;
		}
		current.current?.scrollIntoView?.({ block: "nearest" });
	}, [selected, here]);
	function reset() {
		setSearch("");
		setFilter("messages");
		setFolded(new Set());
		setCursor(model.tip);
		current.current?.scrollIntoView?.({ block: "center" });
	}
	function toggle(id: number) {
		const next = new Set(folded);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		setFolded(next);
		setCursor(id);
	}
	function choose(node: Point) {
		setCursor(node.id);
		select(node.id);
	}
	function key(event: KeyboardEvent) {
		if (event.nativeEvent.isComposing || !here) return;
		let next = index;
		switch (event.key) {
			case "ArrowDown":
				next++;
				break;
			case "ArrowUp":
				next--;
				break;
			case "PageDown":
				next += 8;
				break;
			case "PageUp":
				next -= 8;
				break;
			case "ArrowLeft":
			case "ArrowRight": {
				if (!list.current?.contains(event.target as Node) || !rows[index]?.fork || search.trim()) return;
				if ((event.key === "ArrowLeft") !== folded.has(here.id)) toggle(here.id);
				break;
			}
			case "Enter":
				choose(here);
				break;
			case "o":
				if (!event.ctrlKey) return;
				setFilter(filters[(filters.indexOf(filter) + 1) % filters.length]!);
				break;
			default:
				return;
		}
		event.preventDefault();
		if (next !== index) {
			const point = rows[Math.min(rows.length - 1, Math.max(0, next))]!.point;
			setCursor(point.id);
			if (list.current?.contains(event.target as Node))
				list.current.querySelector<HTMLButtonElement>(`[data-point="${point.id}"]`)?.focus();
		}
	}
	if (selected !== undefined)
		return (
			<Details
				{...props}
				point={model.points.get(selected)!}
				back={() => {
					restore.current = true;
					select(undefined);
				}}
			/>
		);
	return (
		<div className={styles.browser}>
			<div className={styles.toolbar}>
				<label className={styles.search}>
					<SearchIcon />
					<input
						ref={query}
						type="search"
						value={search}
						aria-label={t("search")}
						placeholder={t("search")}
						onChange={(e) => {
							setSearch(e.target.value);
							setCursor(-1);
						}}
						onKeyDown={key}
					/>
				</label>
				<select
					aria-label={t("filter")}
					className={styles.select}
					value={filter}
					onChange={(e) => {
						setFilter(e.target.value as Filter);
						setCursor(model.tip);
						setFolded(new Set());
					}}
				>
					{filters.map((f) => (
						<option key={f} value={f}>
							{t(f)}
						</option>
					))}
				</select>
				<IconButton hierarchy="tertiary" title={t("refresh")} aria-label={t("refresh")} onClick={reload}>
					<RefreshIcon />
				</IconButton>
			</div>
			<div className={styles.list} ref={list}>
				{model.points.size === 1 ? (
					<p className={styles.empty}>{t("noEntries")}</p>
				) : rows.length === 0 ? (
					<div className={styles.empty}>
						{t("none")}{" "}
						<Button hierarchy="tertiary" onClick={reset}>
							{t("reset")}
						</Button>
					</div>
				) : (
					rows.map((line) => {
						const { point: p } = line;
						const focused = p.id === here?.id;
						const closed = folded.has(p.id) && !search.trim();
						const active = model.active.has(p.id);
						return (
							<div
								key={p.id}
								className={styles.row}
								data-cursor={focused ? "" : undefined}
								data-path={active ? "" : undefined}
								data-in={line.incoming ? "" : undefined}
								data-out={line.outgoing ? "" : undefined}
							>
								<Graph line={line} />
								{line.fork && !search.trim() ? (
									<button
										className={styles.fold}
										type="button"
										aria-label={closed ? t("unfold") : t("fold")}
										aria-expanded={!closed}
										onClick={() => toggle(p.id)}
									>
										{closed ? <ChevronRightIcon /> : <ExpandMoreIcon />}
									</button>
								) : (
									<span className={styles.dot} />
								)}
								<button
									type="button"
									data-point={p.id}
									ref={focused ? current : undefined}
									tabIndex={focused ? 0 : -1}
									className={styles.entry}
									aria-current={p.id === model.tip ? "step" : undefined}
									onFocus={() => setCursor(p.id)}
									onKeyDown={key}
									onClick={() => choose(p)}
								>
									<span className={styles.meta}>
										<PointTitle point={p} />
										{p.label ? (
											<span className={styles.tag}>
												<KeepIcon />
												{p.label}
											</span>
										) : null}
										{model.tips.has(p.id) ? (
											<span className={p.id === model.tip ? styles.current : styles.tip}>
												{p.id === model.tip ? t("current") : t("tip")}
											</span>
										) : null}
										{p.time ? <time>{time(p.time)}</time> : null}
									</span>
									{p.text ? <span className={styles.snippet}>{p.text}</span> : null}
								</button>
							</div>
						);
					})
				)}
			</div>
			<div className={styles.foot}>
				<span>{t("count", rows.length, model.tips.size)}</span>
				<Button hierarchy="tertiary" density="compact" onClick={reset} iconStart={<CallSplitIcon />}>
					{t("locate")}
				</Button>
			</div>
		</div>
	);
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
function time(value: number) {
	return new Date(value).toDateString() === new Date().toDateString() ? clock.format(value) : date.format(value);
}

function Graph({ line: { rails, depth, split, last } }: { line: Line }) {
	const lanes = Math.min(depth, 7);
	return (
		<span aria-hidden="true" className={styles.graph} style={{ width: `${lanes}em` }}>
			{rails
				.filter((x) => x < lanes)
				.map((x) => (
					<i key={x} style={{ left: `${x}em` }} />
				))}
			{split ? (
				<i className={styles.elbow} data-last={last ? "" : undefined} style={{ left: `${lanes - 1}em` }} />
			) : null}
		</span>
	);
}

function incomplete(point: Point) {
	return (point.role === "tool" || point.role === "result") && !point.includes;
}
function PointTitle({ point }: { point: Point }) {
	const { t } = useMessages(messages);
	return (
		<>
			<strong>{t((point.includes?.length ?? 0) > 1 ? "tools" : point.role)}</strong>
			{point.failed || incomplete(point) ? (
				<span className={styles.tag}>{t(point.failed ? "failed" : "unpaired")}</span>
			) : null}
		</>
	);
}

type DetailsProps = BrowserProps & { point: Point; back: () => void };
function Details({ point, model, source, read, edit, onJump, saveLabel, back, reload }: DetailsProps) {
	const { t } = useMessages(messages);
	const [text, setText] = useState<string>();
	const preview = useAction(read);
	const { overlap } = preview;
	const [label, setLabel] = useState(point.label ?? "");
	const save = useAction(edit);
	const jump = useAction(edit);
	const [summary, setSummary] = useState(false);
	const [focus, setFocus] = useState("");
	const [keep, setKeep] = useState(false);
	const cancel = useRef<AbortController | undefined>(undefined);
	const { common, last, count } = useMemo(() => departure(model, point), [model, point]);
	const labelId = point.labelId ?? point.id;
	const changed = label.trim() !== (point.label ?? "");
	const user = point.role === "user";
	// Editing goes back one entry, even when the prompt itself is current.
	const alreadyHere = point.id === model.tip && (!user || summary);
	const start = point.id === 0;
	const resume = model.tips.has(point.id) && !summary;
	const locked = jump.pending || save.pending;
	const title = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		title.current?.focus();
	}, []);
	useEffect(() => {
		if (start) return;
		const c = new AbortController();
		void overlap((ctx) => read.preview({ id: point.id }, withAbortSignal(c.signal, ctx))).then((result) => {
			if (result.kind === "done") setText(result.value);
		});
		return () => c.abort();
	}, [point.id, start, overlap, read]);
	useEffect(() => () => cancel.current?.abort(), []);
	async function applyLabel() {
		if (!edit) return;
		const value = label.trim();
		const result = await save.run((ctx) => edit.label({ id: labelId, label: value }, ctx));
		if (result.kind === "done") saveLabel(point, value);
	}
	async function go() {
		if (!edit || locked || alreadyHere || incomplete(point)) return;
		const c = new AbortController();
		cancel.current = c;
		const result = await jump.run(async (ctx) => {
			const context = withAbortSignal(c.signal, ctx);
			if (changed) {
				await edit.label({ id: labelId, label: label.trim() }, context);
				saveLabel(point, label.trim());
			}
			return edit.jump(
				{
					source,
					tip: model.tip,
					target: point.id,
					...(summary ? { summary: { focus: focus.trim(), ...(keep && last ? { keep: last.id } : {}) } } : {}),
				},
				context,
			);
		});
		if (result.kind === "done") onJump(result.value);
	}
	function note() {
		if (!edit) return t("readOnly");
		if (incomplete(point)) return t("incomplete");
		if (alreadyHere) return t("here");
		if (start) return t("startText");
		if (user) return t(summary ? "afterPrompt" : "edit");
		if (resume) return t("resume");
		return point.includes ? t("afterTools") : t("fork");
	}
	const why = jump.error || save.error;
	return (
		<div className={styles.details}>
			<div className={styles.toolbar} ref={title} tabIndex={-1}>
				<Button
					hierarchy="tertiary"
					density="compact"
					iconStart={<ArrowBackIcon />}
					onClick={back}
					disabled={locked}
				>
					{t("back")}
				</Button>
				<PointTitle point={point} />
				{point.time ? <time className={styles.when}>{new Date(point.time).toLocaleString()}</time> : null}
			</div>
			{preview.error ? <ErrorLine text={preview.error} /> : null}
			{!start ? (
				<div className={styles.preview}>{text ?? (preview.pending ? t("previewing") : point.text)}</div>
			) : null}
			{!start && edit ? (
				<div className={styles.toolbar}>
					<label className={styles.search}>
						<KeepIcon />
						<input
							aria-label={t("label")}
							placeholder={t("label")}
							maxLength={LABEL_MAX}
							disabled={locked}
							value={label}
							onChange={(e) => setLabel(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.nativeEvent.isComposing && changed) void applyLabel();
							}}
						/>
					</label>
					{changed ? (
						<Button hierarchy="secondary" density="compact" onClick={applyLabel} disabled={locked}>
							{label.trim() ? t("save") : t("remove")}
						</Button>
					) : point.label ? (
						<span className={styles.saved}>
							<CheckIcon />
							{t("saved")}
						</span>
					) : null}
				</div>
			) : null}
			<div className={styles.note} aria-live="polite">
				{note()}
			</div>
			{!alreadyHere && !incomplete(point) && edit ? (
				<>
					{count > 0 ? (
						<div className={styles.options}>
							<label className={styles.choice}>
								<input
									type="checkbox"
									checked={summary}
									disabled={locked}
									onChange={(e) => setSummary(e.target.checked)}
								/>
								{t(user && common === point.id ? "summarizeAfterPrompt" : "carry")}
							</label>
							{summary ? (
								<div className={styles.more}>
									<textarea
										className={styles.focus}
										rows={2}
										placeholder={t("focus")}
										aria-label={t("focus")}
										maxLength={FOCUS_MAX}
										value={focus}
										disabled={locked}
										onChange={(e) => setFocus(e.target.value)}
									/>
									<label className={styles.choice}>
										<input
											type="checkbox"
											checked={keep}
											disabled={locked || !last}
											onChange={(e) => setKeep(e.target.checked)}
										/>
										{t("keep")}
									</label>
									<div className={styles.explain}>{last ? t("original") : t("notAvailable")}</div>
									{last ? <div className={styles.quote}>{last.text}</div> : null}
								</div>
							) : null}
						</div>
					) : null}
					{why ? (
						<div role="alert">
							<ErrorLine text={why} />
							<Button hierarchy="tertiary" onClick={reload}>
								{t("refresh")}
							</Button>
						</div>
					) : null}
					<div className={styles.foot}>
						<span>{t("scope")}</span>
						{jump.pending && summary ? (
							<Button hierarchy="tertiary" onClick={() => cancel.current?.abort()}>
								{t("cancel")}
							</Button>
						) : null}
						<Button hierarchy="primary" disabled={locked} pending={jump.pending} onClick={go}>
							{jump.pending
								? summary
									? t("summing")
									: t("jumping")
								: summary
									? t("summarize")
									: user
										? t("editPrompt")
										: start
											? t("newPath")
											: t("jump")}
						</Button>
					</div>
				</>
			) : save.error ? (
				<ErrorLine text={save.error} />
			) : null}
		</div>
	);
}
