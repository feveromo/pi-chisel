import type { PreviewMode } from "../config.ts";
import type { Theme } from "../host.ts";
import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TUI,
	visibleWidth,
	wrapTextWithAnsi,
} from "../host.ts";
import { createPromptDiff, type PromptDiff } from "./diff.ts";
import { promptDiffHunks, renderPromptDiffView } from "./diff-render.ts";
import {
	type Hint,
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
	SheetSpan,
	SheetView,
} from "./sheet.ts";
import { clampViewportOffset, sliceViewport } from "./viewport.ts";

export type ReviewAction =
	| "accept"
	| "edit"
	| "retry"
	| "model"
	| "context"
	| "previous"
	| "cancel";
export interface ReviewPosition {
	view: PreviewMode;
	offset: number;
}
type ReviewView = PreviewMode | "diff";

/** Preview rows before the first render measures the terminal. */
const PREVIEW_ROWS = 11;
const MIN_PREVIEW_ROWS = 3;
const MAX_PREVIEW_ROWS = 20;
/** The share of the terminal's rows the review frame may take. */
const FRAME_SHARE = 0.84;
const REVIEW_ACTION_BY_KEY: Readonly<Record<string, ReviewAction>> = {
	a: "accept",
	e: "edit",
	r: "retry",
	m: "model",
	q: "cancel",
	c: "context",
	b: "previous",
};
const REVIEW_ACTIONS: ReadonlySet<string> = new Set(
	Object.values(REVIEW_ACTION_BY_KEY),
);
const REVIEW_VIEWS: readonly ReviewView[] = ["optimized", "diff", "original"];

export interface PromptReviewOptions {
	original: string;
	optimized: string;
	initialView: PreviewMode;
	modelRef: string;
	contextSummary: string;
	warning?: string;
	hasPrevious?: boolean;
	position?: ReviewPosition;
	onAction: (action: ReviewAction) => void;
}

export class PromptReviewComponent implements Component, SheetView {
	readonly width = 82;
	private view: ReviewView;
	private scrollOffset = 0;
	private renderedLineCount = 0;
	private readonly diff: PromptDiff;
	private readonly changeCount: number;
	private changeOffsets: number[] = [];
	/** The change the change keys last moved to; shown once they moved. */
	private focusedChange = 0;
	private changeMoves = 0;
	private previewRows = PREVIEW_ROWS;
	private lastWidth = 76;

	constructor(
		private readonly tui: TUI,
		private readonly theme: Theme,
		private readonly options: PromptReviewOptions,
	) {
		this.view = options.position?.view ?? options.initialView;
		this.scrollOffset = options.position?.offset ?? 0;
		this.diff = createPromptDiff(options.original, options.optimized);
		this.changeCount = promptDiffHunks(this.diff).length;
	}

	handleInput(data: string): void {
		if (this.handleControlInput(data)) return;
		const key = (
			decodePrintableKey(data) ?? (data.length === 1 ? data : "")
		).toLowerCase();
		this.handleShortcutKey(key);
	}

	private handleControlInput(data: string): boolean {
		if (matchesBinding(data, "tui.select.cancel")) {
			this.options.onAction("cancel");
			return true;
		}
		if (matchesBinding(data, "tui.select.confirm")) {
			this.options.onAction("accept");
			return true;
		}
		if (matchesKey(data, "tab")) {
			this.cycleView();
			return true;
		}
		const step = this.scrollStep(data);
		if (step !== 0) {
			this.scrollTo(this.scrollOffset + step);
			return true;
		}
		if (matchesKey(data, "home")) {
			this.scrollTo(0);
			return true;
		}
		if (matchesKey(data, "end")) {
			this.scrollTo(this.renderedLineCount);
			return true;
		}
		return false;
	}

	private scrollStep(data: string): number {
		if (matchesBinding(data, "tui.select.up")) return -1;
		if (matchesBinding(data, "tui.select.down")) return 1;
		if (matchesBinding(data, "tui.select.pageUp")) return -this.previewRows;
		if (matchesBinding(data, "tui.select.pageDown")) return this.previewRows;
		return 0;
	}

	private handleShortcutKey(key: string): void {
		if (key === "n" || key === "]" || key === "p" || key === "[") {
			this.jumpChange(key === "n" || key === "]" ? 1 : -1);
		} else if (key === "v") this.cycleView();
		else if (key === "d") this.setView("diff");
		else if (key === "o") this.setView("original");
		else {
			const action = REVIEW_ACTION_BY_KEY[key];
			if (action) this.runAction(action);
		}
	}

	private runAction(action: ReviewAction): void {
		if (action !== "previous" || this.options.hasPrevious)
			this.options.onAction(action);
	}

	/** Move to the next or previous change, wrapping; from another view, to the first. */
	private jumpChange(direction: number): void {
		const wasDiff = this.view === "diff";
		this.view = "diff";
		if (this.changeCount === 0) {
			this.setScrollOffset(0);
			return;
		}
		this.focusedChange = wasDiff
			? (this.focusedChange + direction + this.changeCount) % this.changeCount
			: 0;
		this.changeMoves += 1;
		this.contentRows(this.lastWidth);
		this.setScrollOffset(this.changeOffsets[this.focusedChange] ?? 0);
	}

	private cycleView(): void {
		const index = REVIEW_VIEWS.indexOf(this.view);
		this.setView(
			REVIEW_VIEWS[(index + 1) % REVIEW_VIEWS.length] ?? "optimized",
		);
	}

	private setView(view: ReviewView): void {
		this.view = view;
		this.scrollOffset = 0;
		this.focusedChange = 0;
		this.changeMoves = 0;
		this.tui.requestRender();
	}

	/** Scroll by hand: the change keys continue from the change in view. */
	private scrollTo(offset: number): void {
		this.setScrollOffset(offset);
		if (this.view !== "diff") return;
		const inView = this.changeOffsets.findLastIndex(
			(start) => start <= this.scrollOffset,
		);
		if (inView >= 0) this.focusedChange = inView;
	}

	private setScrollOffset(offset: number): void {
		this.scrollOffset = clampViewportOffset(
			offset,
			this.renderedLineCount,
			this.previewRows,
		);
		this.tui.requestRender();
	}

	private contentRows(width: number): string[] {
		if (this.view === "diff") {
			const rendered = renderPromptDiffView(
				this.diff,
				this.theme,
				width,
				this.changeMoves > 0 ? this.focusedChange : -1,
			);
			this.changeOffsets = rendered.changeOffsets;
			this.renderedLineCount = rendered.rows.length;
			return rendered.rows;
		}

		return wrapPlainText(this.shown(), width).map((line) =>
			this.theme.fg("text", line),
		);
	}

	private shown(): string {
		return this.view === "optimized"
			? this.options.optimized
			: this.options.original;
	}

	private unchanged(): boolean {
		return this.options.optimized === this.options.original;
	}

	private viewLabel(view: ReviewView): string {
		if (view === "diff") return "changes";
		if (view === "original") return "original";
		return this.unchanged() ? "already good" : "chiseled";
	}

	/** Character counts for the view: its length, or what the rewrite added and removed. */
	private stats(): SheetSpan[] {
		if (this.view !== "diff")
			return [
				{
					text: `${this.shown().length.toLocaleString()} chars`,
					tone: "muted",
				},
			];
		return [
			{ text: `+${this.diff.addedCharacters}`, tone: "success" },
			{ text: " / ", tone: "dim" },
			{ text: `-${this.diff.removedCharacters}`, tone: "error" },
			{
				text: ` chars${this.diff.coarse ? " · coarse comparison" : ""}`,
				tone: "muted",
			},
		];
	}

	/**
	 * The three views as tabs, the active one in accent capitals so it reads
	 * without color too, then the counts; on their own row when narrow.
	 */
	private heading(width: number): string[] {
		const tabs = REVIEW_VIEWS.map((view) =>
			view === this.view
				? this.theme.fg(
						"accent",
						this.theme.bold(this.viewLabel(view).toUpperCase()),
					)
				: this.theme.fg("dim", this.viewLabel(view)),
		).join("   ");
		// Counts in color where they mean added or removed text, dim otherwise.
		const stats = this.stats()
			.map((span) =>
				this.theme.fg(
					span.tone === "success" || span.tone === "error" ? span.tone : "dim",
					span.text,
				),
			)
			.join("");
		const joined = `${tabs}${this.theme.fg("dim", "  ·  ")}${stats}`;
		return visibleWidth(joined) <= width ? [joined] : [tabs, stats];
	}

	private wrappedRow(
		text: string,
		color: "muted" | "warning",
		width: number,
	): string[] {
		const safe = sanitizeInline(text);
		return wrapTextWithAnsi(this.theme.fg(color, safe), Math.max(1, width)).map(
			(line) => ` ${line}`,
		);
	}

	private hints(width: number): string[] {
		const groups: Hint[][] = [
			[
				{ key: bindingLabel("tui.select.confirm"), label: "use this" },
				{ key: "e", label: "tune it" },
				{ key: "tab", label: "switch view" },
			],
			[
				{ key: "r", label: "another pass" },
				{ key: "c", label: "context" },
				{ key: "m", label: "switch model" },
				...(this.options.hasPrevious
					? [{ key: "b", label: "previous candidate" }]
					: []),
			],
			// D/O jump between views from anywhere (README); only the change keys are diff-only.
			this.view === "diff"
				? [{ key: "n/p", label: "next/previous change" }]
				: [],
			[{ key: bindingLabel("tui.select.cancel"), label: "keep original" }],
		];
		return groups.flatMap((group) =>
			hintRows(this.theme, group, width).map((line) => ` ${line}`),
		);
	}

	render(width: number): string[] {
		const inner = Math.max(10, width - 6);
		this.lastWidth = inner;
		const header = [
			...this.wrappedRow(`Model: ${this.options.modelRef}`, "muted", inner),
			...this.wrappedRow(
				`Context supplied: ${this.options.contextSummary}`,
				"muted",
				inner,
			),
			...this.wrappedRow(
				`Still unsent · ${bindingLabel("tui.select.confirm").replace(/^./, (first) => first.toUpperCase())} replaces your draft; nothing gets submitted`,
				"muted",
				inner,
			),
			...(this.options.warning
				? this.wrappedRow(this.options.warning, "warning", inner)
				: []),
			"",
			...this.heading(inner).map((line) => ` ${line}`),
			"",
		];
		const hints = this.hints(inner);
		// Header, a blank row, the hints and the two frame borders around the preview.
		const chrome = header.length + 1 + hints.length + 2;
		this.previewRows = Math.max(
			MIN_PREVIEW_ROWS,
			Math.min(
				MAX_PREVIEW_ROWS,
				Math.floor((this.tui.terminal?.rows ?? 42) * FRAME_SHARE) - chrome,
			),
		);
		const content = this.contentRows(inner);
		this.renderedLineCount = content.length;
		const viewport = sliceViewport(
			content,
			this.scrollOffset,
			this.previewRows,
		);
		this.scrollOffset = viewport.offset;
		if (this.options.position) {
			this.options.position.view = this.view;
			this.options.position.offset = this.scrollOffset;
		}

		const first = viewport.offset + 1;
		const last = viewport.offset + viewport.items.length;
		const status = viewport.hasOverflow
			? `rows ${first}–${last} of ${viewport.total} · ${bindingLabel("tui.select.up")}${bindingLabel("tui.select.down")} ${bindingLabel("tui.select.pageUp")}/${bindingLabel("tui.select.pageDown")}`
			: undefined;

		return overlayFrame(
			this.theme,
			width,
			[...header, ...viewport.items.map((line) => `  ${line}`), "", ...hints],
			true,
			{
				title: "✦ Fresh off the Chisel",
				...(status ? { status } : {}),
			},
		);
	}

	describe(): Sheet {
		const { modelRef, contextSummary, warning } = this.options;
		const blocks: SheetBlock[] = [
			{
				kind: "line",
				key: "meta",
				spans: [
					{ text: sanitizeInline(modelRef), tone: "code" },
					{ text: `  ·  ${sanitizeInline(contextSummary)}`, tone: "muted" },
				],
			},
		];
		if (warning)
			blocks.push({
				kind: "line",
				key: "warning",
				spans: [{ text: sanitizeInline(warning), tone: "warning" }],
			});
		blocks.push({
			kind: "tabs",
			key: "views",
			items: REVIEW_VIEWS.map((view) => {
				const label = this.viewLabel(view);
				return {
					id: view,
					label: `${label.charAt(0).toUpperCase()}${label.slice(1)}`,
				};
			}),
			active: this.view,
			aside: this.stats(),
		});
		blocks.push(this.contentBlock());
		return {
			title: "✦ Fresh off the Chisel",
			subtitle: this.unchanged() ? "already good" : "ready to review",
			size: "lg",
			scrollKeys: "all",
			page: this.view,
			blocks,
			footnote: [
				{
					text: "Still unsent · Use this replaces your draft; nothing gets submitted",
					tone: "muted",
				},
			],
			actions: this.sheetActions(),
		};
	}

	private contentBlock(): SheetBlock {
		if (this.view === "diff")
			return {
				kind: "changes",
				key: "changes",
				hunks: promptDiffHunks(this.diff).map((hunk) =>
					hunk.parts.map((part): SheetSpan => {
						const text = sanitizeForDisplay(part.text);
						if (part.kind === "added") return { text, tone: "ins" };
						if (part.kind === "removed") return { text, tone: "del" };
						return { text };
					}),
				),
				focus: this.focusedChange,
				moves: this.changeMoves,
				empty: "Already good · no wording changes.",
			};
		const shown = sanitizeForDisplay(this.shown());
		return {
			kind: "prose",
			key: "text",
			spans: shown.trim()
				? [{ text: shown }]
				: [{ text: "Nothing here.", tone: "muted" }],
		};
	}

	private sheetActions(): SheetAction[] {
		const confirm = bindingKey("tui.select.confirm");
		const cancel = bindingKey("tui.select.cancel");
		return [
			{ id: "retry", label: "Another pass", key: "r", secondary: true },
			{ id: "context", label: "Context", key: "c", secondary: true },
			{ id: "model", label: "Switch model", key: "m", secondary: true },
			...(this.options.hasPrevious
				? [
						{
							id: "previous",
							label: "Previous",
							key: "b",
							secondary: true,
						},
					]
				: []),
			{
				id: "cancel",
				label: "Keep original",
				...(cancel ? { key: cancel } : {}),
				variant: "quiet",
			},
			{ id: "edit", label: "Tune", key: "e" },
			{
				id: "accept",
				label: "Use this",
				...(confirm ? { key: confirm } : {}),
				variant: "primary",
			},
		];
	}

	act(event: SheetEvent): void {
		if (event.type === "action") {
			if (REVIEW_ACTIONS.has(event.id))
				this.runAction(event.id as ReviewAction);
			return;
		}
		const view = REVIEW_VIEWS.find((candidate) => candidate === event.item);
		if (event.block === "views" && view) this.setView(view);
	}

	invalidate(): void {}
}
