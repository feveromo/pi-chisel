import { referenceFromSources } from "../evidence.ts";
import type { Theme } from "../host.ts";
import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TUI,
	truncateLine,
} from "../host.ts";
import type { ContextSource } from "../request-builder.ts";
import {
	hintRows,
	overlayFrame,
	sanitizeForDisplay,
	sanitizeInline,
	wrapPlainText,
} from "./frame.ts";
import { bindingKey, bindingLabel, matchesBinding } from "./keys.ts";
import type {
	Sheet,
	SheetAction,
	SheetBlock,
	SheetEvent,
	SheetView,
} from "./sheet.ts";
import { sliceViewport } from "./viewport.ts";

const NO_SOURCES =
	"No eligible sources. Context mode none disables workspace, session, and tool evidence.";
const NOTICE =
	"Source inclusion is not verification. Preview is display-sanitized.";

export interface ContextInspectorOptions {
	sources: readonly ContextSource[];
	selected: readonly ContextSource[];
	budget: number;
	modelRef: string;
	beforeFirstSend: boolean;
	/** Source IDs actually supplied for the candidate currently in review. */
	suppliedIds?: readonly string[];
	note?: string;
	onDone: (sources: ContextSource[] | undefined) => void;
}

export class ContextInspector implements Component, SheetView {
	private readonly selected: Set<string>;
	private index = 0;
	private offset = 0;
	private warning = "";
	private previewRows = 7;
	constructor(
		private readonly tui: TUI,
		private readonly theme: Theme,
		private readonly options: ContextInspectorOptions,
	) {
		this.selected = new Set(options.selected.map((s) => s.id));
	}
	private selection(): ContextSource[] {
		return this.options.sources.filter((s) => this.selected.has(s.id));
	}
	private focus(index: number): void {
		this.index = Math.max(0, Math.min(this.options.sources.length - 1, index));
		this.offset = 0;
	}
	private focusTools(): void {
		const index = this.options.sources.findIndex((s) => s.kind === "tool");
		if (index >= 0) this.focus(index);
	}
	/** Include or exclude the focused source, within the tool and token limits. */
	private toggle(): void {
		const source = this.options.sources[this.index];
		if (!source) return;
		if (this.selected.has(source.id)) {
			this.selected.delete(source.id);
			return;
		}
		const next = [...this.selection(), source];
		const toolTokens = referenceFromSources(next)?.tools?.estimatedTokens ?? 0;
		if (toolTokens > 512 || next.filter((s) => s.kind === "tool").length > 3)
			this.warning = "At most 3 tool excerpts / 512 tokens per pass.";
		else if (
			(referenceFromSources(next)?.estimatedTokens ?? 0) > this.options.budget
		)
			this.warning = "Not enough room. Exclude another source first.";
		else {
			this.selected.add(source.id);
			this.warning = "";
		}
	}
	handleInput(data: string): void {
		if (matchesBinding(data, "tui.select.cancel")) {
			this.options.onDone(undefined);
			return;
		}
		if (matchesBinding(data, "tui.select.confirm")) {
			this.options.onDone(this.selection());
			return;
		}
		const up = matchesBinding(data, "tui.select.up");
		if (up || matchesBinding(data, "tui.select.down"))
			this.focus(this.index + (up ? -1 : 1));
		else if (matchesBinding(data, "tui.select.pageUp"))
			this.offset = Math.max(0, this.offset - this.previewRows);
		else if (matchesBinding(data, "tui.select.pageDown"))
			this.offset += this.previewRows;
		else if (matchesKey(data, "home")) this.offset = 0;
		else if (matchesKey(data, "end")) this.offset = Number.MAX_SAFE_INTEGER;
		else if (matchesKey(data, "space")) this.toggle();
		else {
			const key = (decodePrintableKey(data) ?? data).toLowerCase();
			if (key === "0") this.selected.clear();
			else if (key === "t") this.focusTools();
		}
		this.tui.requestRender();
	}
	private status(): string {
		return this.options.beforeFirstSend
			? "Nothing sent yet. Only checked excerpts will be supplied."
			: "Changing this cannot unsend earlier requests.";
	}
	private tally(): string {
		const tokens = referenceFromSources(this.selection())?.estimatedTokens ?? 0;
		return `${this.selected.size} sources · ~${tokens}/${this.options.budget} tokens · tools opt-in`;
	}
	private title(): string {
		return this.options.beforeFirstSend
			? "before sending"
			: "context for the next pass";
	}
	render(width: number): string[] {
		const inner = Math.max(10, width - 6);
		const theme = this.theme;
		const options = this.options;
		const source = options.sources[this.index];
		const row = (s: string, color: "muted" | "warning" | "accent" = "muted") =>
			wrapPlainText(s, inner).map((line) => ` ${theme.fg(color, line)}`);
		const header = [
			...row(`Model: ${options.modelRef}`),
			...row(this.status()),
			...row(this.tally()),
			...(options.suppliedIds
				? row(
						"Checks select the next pass; 'supplied' marks this candidate's context.",
					)
				: []),
			...(options.note ? row(options.note, "warning") : []),
		];
		const footer = [
			...row(this.warning || NOTICE, this.warning ? "warning" : "muted"),
			...hintRows(
				theme,
				[
					{
						key: `${bindingLabel("tui.select.up")}${bindingLabel("tui.select.down")}`,
						label: "source",
					},
					{ key: "space", label: "include/exclude" },
					{ key: "t", label: "tools" },
					{ key: "0", label: "none" },
					{
						key: `${bindingLabel("tui.select.pageUp")}/${bindingLabel("tui.select.pageDown")}`,
						label: "excerpt",
					},
					{ key: bindingLabel("tui.select.confirm"), label: "generate" },
					{ key: bindingLabel("tui.select.cancel"), label: "back" },
				],
				inner,
			).map((line) => ` ${line}`),
		];
		const available = Math.max(
			5,
			Math.floor((this.tui.terminal?.rows ?? 42) * 0.84) -
				header.length -
				footer.length -
				5,
		);
		const listRows = Math.min(
			5,
			Math.max(1, Math.floor(available / 3)),
			options.sources.length,
		);
		const listStart = Math.max(
			0,
			Math.min(
				this.index - Math.floor(listRows / 2),
				options.sources.length - listRows,
			),
		);
		const list = options.sources
			.slice(listStart, listStart + listRows)
			.map((s, index) => {
				const selected = this.selected.has(s.id);
				const focused = listStart + index === this.index;
				return ` ${theme.fg(focused ? "accent" : "muted", truncateLine(`${focused ? "›" : " "} [${selected ? "x" : " "}] ${options.suppliedIds?.includes(s.id) ? "supplied · " : ""}${sanitizeInline(s.label)}${s.truncated ? " · excerpt" : ""}`, inner))}`;
			});
		this.previewRows = Math.max(2, available - list.length);
		const lines = wrapPlainText(source?.text ?? NO_SOURCES, inner);
		const viewport = sliceViewport(lines, this.offset, this.previewRows);
		this.offset = viewport.offset;
		return overlayFrame(
			theme,
			width,
			[
				...header,
				"",
				...list,
				...row(
					source
						? `Excerpt ${this.index + 1}/${options.sources.length} · rows ${viewport.offset + 1}–${viewport.offset + viewport.items.length}/${viewport.total}`
						: "Draft only",
				),
				...viewport.items.map((line) => ` ${theme.fg("text", line)}`),
				"",
				...footer,
			],
			true,
			{ title: `✦ Chisel · ${this.title()}` },
		);
	}
	describe(): Sheet {
		const options = this.options;
		const source = options.sources[this.index];
		const blocks: SheetBlock[] = [
			{
				kind: "line",
				key: "meta",
				spans: [
					{ text: sanitizeInline(options.modelRef), tone: "code" },
					{ text: `  ·  ${this.tally()}`, tone: "muted" },
				],
			},
			{
				kind: "line",
				key: "status",
				spans: [
					{ text: this.status(), tone: "muted" },
					...(options.suppliedIds
						? [
								{
									text: " Checks select the next pass; 'supplied' marks this candidate's context.",
									tone: "muted" as const,
								},
							]
						: []),
				],
			},
		];
		if (options.note)
			blocks.push({
				kind: "line",
				key: "note",
				spans: [{ text: sanitizeInline(options.note), tone: "warning" }],
			});
		blocks.push({
			kind: "list",
			key: "sources",
			items: options.sources.map((s) => {
				const detail = [
					options.suppliedIds?.includes(s.id) ? "supplied" : "",
					s.truncated ? "excerpt" : "",
				]
					.filter(Boolean)
					.join(" · ");
				return {
					id: s.id,
					label: sanitizeInline(s.label),
					...(detail ? { detail } : {}),
					value: this.selected.has(s.id) ? "✓ included" : "excluded",
				};
			}),
			...(source ? { selected: source.id } : {}),
			empty: NO_SOURCES,
			rows: 6,
		});
		if (source)
			blocks.push({
				kind: "excerpt",
				key: "excerpt",
				title: [
					{
						text: `Excerpt ${this.index + 1} of ${options.sources.length}`,
						tone: "muted",
					},
				],
				text: sanitizeForDisplay(source.text),
			});
		const confirm = bindingKey("tui.select.confirm");
		const cancel = bindingKey("tui.select.cancel");
		const actions: SheetAction[] = [
			...(source
				? [
						{
							id: "toggle",
							label: this.selected.has(source.id) ? "Exclude" : "Include",
							key: "space",
							secondary: true,
						},
					]
				: []),
			...(options.sources.some((s) => s.kind === "tool")
				? [{ id: "tools", label: "Tools", key: "t", secondary: true }]
				: []),
			...(this.selected.size > 0
				? [{ id: "none", label: "None", key: "0", secondary: true }]
				: []),
			{
				id: "cancel",
				label: "Back",
				...(cancel ? { key: cancel } : {}),
				variant: "quiet",
			},
			{
				id: "confirm",
				label: "Generate",
				...(confirm ? { key: confirm } : {}),
				variant: "primary",
			},
		];
		return {
			title: "✦ Chisel",
			subtitle: this.title(),
			size: "lg",
			scrollKeys: "pages",
			blocks,
			footnote: [
				{
					text: this.warning || NOTICE,
					tone: this.warning ? "warning" : "muted",
				},
			],
			actions,
		};
	}
	act(event: SheetEvent): void {
		if (event.type === "action") {
			if (event.id === "cancel") this.options.onDone(undefined);
			else if (event.id === "confirm") this.options.onDone(this.selection());
			else if (event.id === "toggle") this.toggle();
			else if (event.id === "tools") this.focusTools();
			else if (event.id === "none") this.selected.clear();
			return;
		}
		const index = this.options.sources.findIndex((s) => s.id === event.item);
		if (event.block !== "sources" || index < 0) return;
		this.focus(index);
		if (event.type === "activate") this.toggle();
	}
	invalidate(): void {}
}
