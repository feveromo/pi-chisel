import type { OptimizerModelPreference } from "../config.ts";
import type { Api, Model } from "../host.ts";
import {
	Container,
	type Focusable,
	fuzzyFilter,
	Input,
	Spacer,
	Text,
	type Theme,
	type TUI,
	truncateLine,
} from "../host.ts";
import { FramedContainer, HintBar, sanitizeInline } from "./frame.ts";
import { bindingKey, bindingLabel, matchesBinding } from "./keys.ts";
import type { Sheet, SheetEvent, SheetView } from "./sheet.ts";

export type ModelPickerResult =
	| { kind: "current" }
	| { kind: "pinned"; model: Model<Api> };

interface PickerEntry {
	/** Unique among the entries: what a native list names it by. */
	id: string;
	result: ModelPickerResult;
	label: string;
	description: string;
	searchText: string;
	selected: boolean;
}

export class OptimizerModelPicker
	extends FramedContainer
	implements Focusable, SheetView
{
	readonly width = 82;
	private readonly searchInput = new Input();
	private readonly listContainer = new Container();
	private readonly allEntries: PickerEntry[];
	private filteredEntries: PickerEntry[];
	private selectedIndex = 0;
	private _focused = false;

	get focused(): boolean {
		return this._focused;
	}

	set focused(value: boolean) {
		this._focused = value;
		this.searchInput.focused = value;
	}

	constructor(
		private readonly tui: TUI,
		private readonly theme: Theme,
		currentModel: Model<Api> | undefined,
		availableModels: Model<Api>[],
		preference: OptimizerModelPreference | null,
		private readonly done: (result: ModelPickerResult | undefined) => void,
	) {
		super(theme, "✦ Chisel · model");
		const currentDescription = currentModel
			? `${sanitizeInline(currentModel.provider)}/${sanitizeInline(currentModel.id)} · follows future chat-model changes`
			: "No chat model is currently selected";
		this.allEntries = [
			{
				id: "current",
				result: { kind: "current" },
				label: "Use current chat model",
				description: currentDescription,
				searchText: `current chat model ${currentDescription}`,
				selected: preference === null,
			},
			...[...availableModels]
				.sort((a, b) =>
					`${a.provider}/${a.id}`.localeCompare(`${b.provider}/${b.id}`),
				)
				.map((model, index) => ({
					id: `model-${index}`,
					result: { kind: "pinned" as const, model },
					label: `${sanitizeInline(model.provider)}/${sanitizeInline(model.id)}`,
					description: sanitizeInline(model.name),
					searchText: sanitizeInline(
						`${model.provider} ${model.id} ${model.name}`,
					),
					selected:
						preference?.provider === model.provider &&
						preference?.id === model.id,
				})),
		];
		this.filteredEntries = this.allEntries;
		this.selectedIndex = Math.max(
			0,
			this.allEntries.findIndex((entry) => entry.selected),
		);

		this.addChild(
			new Text(
				theme.fg(
					"muted",
					"Choose the model Chisel uses. Your chat model stays put. Type to filter.",
				),
				0,
				0,
			),
		);
		this.addChild(new Spacer(1));
		this.addChild(this.searchInput);
		this.addChild(new Spacer(1));
		this.addChild(this.listContainer);
		this.addChild(new Spacer(1));
		this.addChild(
			new HintBar(theme, [
				{
					key: `${bindingLabel("tui.select.up")}${bindingLabel("tui.select.down")}`,
					label: "navigate",
				},
				{ key: bindingLabel("tui.select.confirm"), label: "select" },
				{ key: bindingLabel("tui.select.cancel"), label: "close" },
			]),
		);
		this.updateList();
	}

	handleInput(data: string): void {
		if (matchesBinding(data, "tui.select.cancel")) {
			this.done(undefined);
			return;
		}
		if (matchesBinding(data, "tui.select.confirm")) {
			const entry = this.filteredEntries[this.selectedIndex];
			if (entry) this.done(entry.result);
			return;
		}
		if (matchesBinding(data, "tui.select.up")) {
			if (this.filteredEntries.length > 0) {
				this.selectedIndex =
					this.selectedIndex === 0
						? this.filteredEntries.length - 1
						: this.selectedIndex - 1;
			}
		} else if (matchesBinding(data, "tui.select.down")) {
			if (this.filteredEntries.length > 0) {
				this.selectedIndex =
					this.selectedIndex === this.filteredEntries.length - 1
						? 0
						: this.selectedIndex + 1;
			}
		} else {
			this.searchInput.handleInput(data);
			const query = this.searchInput.getValue();
			this.filteredEntries = query
				? fuzzyFilter(this.allEntries, query, (entry) => entry.searchText)
				: this.allEntries;
			this.selectedIndex = 0;
		}
		this.updateList();
		this.tui.requestRender();
	}

	describe(): Sheet {
		const confirm = bindingKey("tui.select.confirm");
		const cancel = bindingKey("tui.select.cancel");
		const current = this.filteredEntries[this.selectedIndex];
		return {
			title: "✦ Chisel",
			subtitle: "model",
			size: "md",
			scrollKeys: "none",
			blocks: [
				{
					kind: "line",
					key: "intro",
					spans: [
						{
							text: "Choose the model Chisel uses. Your chat model stays put.",
							tone: "muted",
						},
					],
				},
				{
					kind: "search",
					key: "search",
					query: sanitizeInline(this.searchInput.getValue()),
					placeholder: "Type to search models",
				},
				{
					kind: "list",
					key: "models",
					items: this.filteredEntries.map((entry) => ({
						id: entry.id,
						label: entry.label,
						detail: entry.description,
						...(entry.selected ? { value: "✓ in use" } : {}),
					})),
					...(current ? { selected: current.id } : {}),
					empty: "No matching authenticated models",
					rows: 10,
				},
			],
			actions: [
				{
					id: "cancel",
					label: "Close",
					...(cancel ? { key: cancel } : {}),
					variant: "quiet",
				},
				{
					id: "confirm",
					label: "Select",
					...(confirm ? { key: confirm } : {}),
					variant: "primary",
				},
			],
		};
	}

	act(event: SheetEvent): void {
		if (event.type === "action") {
			if (event.id === "cancel") this.done(undefined);
			else if (event.id === "confirm") {
				const entry = this.filteredEntries[this.selectedIndex];
				if (entry) this.done(entry.result);
			}
			return;
		}
		const index = this.filteredEntries.findIndex(
			(entry) => entry.id === event.item,
		);
		const entry = this.filteredEntries[index];
		if (event.block !== "models" || !entry) return;
		if (event.type === "activate") {
			this.done(entry.result);
			return;
		}
		this.selectedIndex = index;
		this.updateList();
	}

	private updateList(): void {
		this.listContainer.clear();
		const maxVisible = 10;
		const start = Math.max(
			0,
			Math.min(
				this.selectedIndex - Math.floor(maxVisible / 2),
				this.filteredEntries.length - maxVisible,
			),
		);
		const end = Math.min(start + maxVisible, this.filteredEntries.length);

		for (let index = start; index < end; index += 1) {
			const entry = this.filteredEntries[index];
			if (!entry) continue;
			const active = index === this.selectedIndex;
			const theme = this.theme;
			// One row per model, cut to the width; the active one's details hang below it.
			this.listContainer.addChild({
				render: (width: number) => {
					const mark = entry.selected ? " ✓" : "";
					const label = truncateLine(
						entry.label,
						Math.max(1, width - 2 - mark.length),
					);
					return [
						`${active ? theme.fg("accent", "→ ") : "  "}${theme.fg(active ? "accent" : "text", label)}${theme.fg("success", mark)}`,
					];
				},
				invalidate: () => {},
			});
			if (active)
				this.listContainer.addChild(
					new Text(this.theme.fg("muted", entry.description), 4, 0),
				);
		}

		if (this.filteredEntries.length === 0) {
			this.listContainer.addChild(
				new Text(
					this.theme.fg("warning", "  No matching authenticated models"),
					0,
					0,
				),
			);
		} else if (start > 0 || end < this.filteredEntries.length) {
			this.listContainer.addChild(
				new Text(
					this.theme.fg(
						"dim",
						`  (${this.selectedIndex + 1}/${this.filteredEntries.length})`,
					),
					0,
					0,
				),
			);
		}
	}
}
