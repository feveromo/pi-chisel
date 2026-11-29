import {
	type Component,
	createProgressLoader,
	type Theme,
	type TUI,
	visibleWidth,
} from "../host.ts";
import {
	hintRows,
	overlayFrame,
	sanitizeInline,
	wrapPlainText,
} from "./frame.ts";
import { bindingKey, bindingLabel } from "./keys.ts";
import type { Sheet, SheetBlock, SheetEvent, SheetView } from "./sheet.ts";

const WORKING = "Shaping a sharper prompt…";

export class PromptOptimizationLoader implements Component, SheetView {
	private readonly loader: ReturnType<typeof createProgressLoader>;
	private message = WORKING;
	private abortHandler: (() => void) | undefined;

	constructor(
		tui: TUI,
		private readonly theme: Theme,
		private readonly modelRef: string,
		private readonly contextSummary: string,
		private readonly warning?: string,
	) {
		this.loader = createProgressLoader(
			tui,
			(text) => theme.fg("accent", text),
			(text) => theme.fg("text", text),
			WORKING,
			["·", "○", "◌", "●", "◌", "○"],
		);
	}

	get signal(): AbortSignal {
		return this.loader.signal;
	}

	set onAbort(callback: (() => void) | undefined) {
		this.abortHandler = callback;
		if (callback) this.loader.onAbort = callback;
		else delete this.loader.onAbort;
	}

	setProgress(characters: number): void {
		if (characters <= 0) return;
		this.message = `${WORKING} ${characters.toLocaleString()} chars`;
		this.loader.setMessage(this.message);
	}

	handleInput(data: string): void {
		this.loader.handleInput(data);
	}

	render(width: number): string[] {
		const inner = Math.max(10, width - 4);
		// Details hang under the status text, past the spinner and its space.
		const detail = (text: string, color: "muted" | "warning") =>
			wrapPlainText(sanitizeInline(text), Math.max(1, inner - 3)).map(
				(line) => `   ${this.theme.fg(color, line)}`,
			);
		// Host loaders lead with a blank row; the frame supplies that spacing.
		const status = this.loader
			.render(inner)
			.filter((line) => visibleWidth(line.trim()) > 0);
		return overlayFrame(
			this.theme,
			width,
			[
				...status,
				...detail(`Model: ${this.modelRef}`, "muted"),
				...detail(`Context supplied: ${this.contextSummary}`, "muted"),
				...(this.warning ? detail(this.warning, "warning") : []),
				"",
				...hintRows(
					this.theme,
					[{ key: bindingLabel("tui.select.cancel"), label: "keep original" }],
					inner,
				).map((line) => ` ${line}`),
			],
			true,
			{ title: "✦ Chisel · working" },
		);
	}

	describe(): Sheet {
		const cancel = bindingKey("tui.select.cancel");
		const blocks: SheetBlock[] = [
			{ kind: "progress", key: "progress", label: this.message },
			{
				kind: "line",
				key: "meta",
				spans: [
					{ text: sanitizeInline(this.modelRef), tone: "code" },
					{
						text: `  ·  ${sanitizeInline(this.contextSummary)}`,
						tone: "muted",
					},
				],
			},
		];
		if (this.warning)
			blocks.push({
				kind: "line",
				key: "warning",
				spans: [{ text: sanitizeInline(this.warning), tone: "warning" }],
			});
		return {
			title: "✦ Chisel",
			subtitle: "working",
			size: "lg",
			scrollKeys: "none",
			blocks,
			actions: [
				{
					id: "cancel",
					label: "Keep original",
					...(cancel ? { key: cancel } : {}),
					variant: "quiet",
				},
			],
		};
	}

	act(event: SheetEvent): void {
		if (event.type === "action" && event.id === "cancel") this.abortHandler?.();
	}

	invalidate(): void {
		this.loader.invalidate();
	}

	dispose(): void {
		this.loader.dispose();
	}
}
