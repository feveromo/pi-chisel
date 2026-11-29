import type { OptimizerConfig } from "../config.ts";
import {
	decodePrintableKey,
	getSettingsListTheme,
	type KeybindingsConfig,
	type SettingItem,
	SettingsList,
	Spacer,
	Text,
	type Theme,
	type TUI,
} from "../host.ts";
import { FramedContainer, HintBar, sanitizeInline } from "./frame.ts";
import { bindingKey, bindingLabel, matchesBinding } from "./keys.ts";
import type { Sheet, SheetBlock, SheetEvent, SheetView } from "./sheet.ts";

export type SettingsAction = "close" | "model" | "shortcut";

export interface SettingsResult {
	action: SettingsAction;
	config: OptimizerConfig;
	resolvedKeybindings: KeybindingsConfig;
}

export class OptimizerSettingsComponent
	extends FramedContainer
	implements SheetView
{
	readonly width = 76;
	private readonly settingsList: SettingsList;
	private readonly working: OptimizerConfig;
	private readonly items: SettingItem[];
	/** The focused setting; the list draws it, this component moves it. */
	private index = 0;

	constructor(
		private readonly tui: TUI,
		theme: Theme,
		config: OptimizerConfig,
		private readonly modelLabel: string,
		resolvedKeybindings: KeybindingsConfig,
		done: (result: SettingsResult) => void,
	) {
		super(theme, "✦ Chisel · settings");
		this.working = structuredClone(config);
		this.items = [
			{
				id: "contextMode",
				label: "Grounding context",
				description:
					"auto adapts workspace + session evidence; recent uses the full bounded session; none sends only the draft",
				currentValue: config.contextMode,
				values: ["auto", "recent", "none"],
			},
			{
				id: "inspectContext",
				label: "Inspect before sending",
				description:
					"Review exact sources before every request; tool excerpts always require explicit selection",
				currentValue: config.inspectContext ? "on" : "off",
				values: ["off", "on"],
			},
			{
				id: "contextTokenBudget",
				label: "Context token budget",
				description:
					"Maximum combined workspace and session evidence; the draft is never truncated",
				currentValue: String(config.contextTokenBudget),
				values: ["512", "1024", "1800", "2048", "4096", "8192"],
			},
			{
				id: "intensity",
				label: "Editing intensity",
				description:
					"light cleans up; standard clarifies; strong builds out rough ideas with useful detail",
				currentValue: config.intensity,
				values: ["light", "standard", "strong"],
			},
			{
				id: "previewMode",
				label: "Review opens on",
				description: "Start on the rewrite, original, or focused changes",
				currentValue: config.previewMode,
				values: ["optimized", "diff", "original"],
			},
		];

		this.addChild(
			new Text(theme.fg("muted", `Model: ${sanitizeInline(modelLabel)}`), 0, 0),
		);
		this.addChild(
			new Text(theme.fg("muted", `Shortcut: ${config.shortcut}`), 0, 0),
		);
		this.addChild(new Spacer(1));

		this.settingsList = new SettingsList(
			this.items,
			8,
			getSettingsListTheme(),
			(id, value) => this.apply(id, value),
			() =>
				done({ action: "close", config: this.working, resolvedKeybindings }),
		);
		this.addChild(this.settingsList);
		this.addChild(new Spacer(1));
		this.addChild(
			new HintBar(theme, [
				{ key: "m", label: "choose model" },
				{ key: "k", label: "change shortcut" },
				{ key: bindingLabel("tui.select.cancel"), label: "save and close" },
			]),
		);

		this.finish = (action: SettingsAction) =>
			done({ action, config: this.working, resolvedKeybindings });
	}

	private readonly finish: (action: SettingsAction) => void;

	private apply(id: string, value: string): void {
		if (id === "contextMode")
			this.working.contextMode = value as OptimizerConfig["contextMode"];
		else if (id === "inspectContext")
			this.working.inspectContext = value === "on";
		else if (id === "contextTokenBudget")
			this.working.contextTokenBudget = Number(value);
		else if (id === "intensity")
			this.working.intensity = value as OptimizerConfig["intensity"];
		else if (id === "previewMode")
			this.working.previewMode = value as OptimizerConfig["previewMode"];
	}

	private focus(index: number): void {
		const item = this.items[index];
		if (!item) return;
		this.index = index;
		this.settingsList.selectItem(item.id);
	}

	/** Step the focused setting to its next value. */
	private cycle(): void {
		const item = this.items[this.index];
		const values = item?.values;
		if (!item || !values?.length) return;
		const next =
			values[(values.indexOf(item.currentValue) + 1) % values.length] ??
			item.currentValue;
		this.settingsList.updateValue(item.id, next);
		this.apply(item.id, next);
	}

	handleInput(data: string): void {
		if (matchesBinding(data, "tui.select.cancel")) {
			this.finish("close");
			return;
		}
		const key = (
			decodePrintableKey(data) ?? (data.length === 1 ? data : "")
		).toLowerCase();
		if (key === "m") {
			this.finish("model");
			return;
		}
		if (key === "k") {
			this.finish("shortcut");
			return;
		}
		const last = this.items.length - 1;
		if (matchesBinding(data, "tui.select.up"))
			this.focus(this.index === 0 ? last : this.index - 1);
		else if (matchesBinding(data, "tui.select.down"))
			this.focus(this.index === last ? 0 : this.index + 1);
		else if (matchesBinding(data, "tui.select.confirm") || key === " ")
			this.cycle();
		this.tui.requestRender();
	}

	describe(): Sheet {
		const cancel = bindingKey("tui.select.cancel");
		const focused = this.items[this.index];
		const blocks: SheetBlock[] = [
			{
				kind: "line",
				key: "meta",
				spans: [
					{ text: "Model ", tone: "muted" },
					{ text: sanitizeInline(this.modelLabel), tone: "code" },
					{ text: "  ·  Shortcut ", tone: "muted" },
					{ text: sanitizeInline(this.working.shortcut), tone: "code" },
				],
			},
			{
				kind: "list",
				key: "settings",
				items: this.items.map((item) => ({
					id: item.id,
					label: item.label,
					value: item.currentValue,
				})),
				...(focused ? { selected: focused.id } : {}),
				empty: "No settings.",
				rows: this.items.length,
			},
		];
		if (focused?.description)
			blocks.push({
				kind: "line",
				key: "about",
				spans: [{ text: focused.description, tone: "muted" }],
			});
		return {
			title: "✦ Chisel",
			subtitle: "settings",
			size: "md",
			scrollKeys: "none",
			blocks,
			actions: [
				{ id: "model", label: "Choose model", key: "m", secondary: true },
				{
					id: "shortcut",
					label: "Change shortcut",
					key: "k",
					secondary: true,
				},
				{ id: "cycle", label: "Change value", key: "space" },
				{
					id: "close",
					label: "Save and close",
					...(cancel ? { key: cancel } : {}),
					variant: "primary",
				},
			],
		};
	}

	act(event: SheetEvent): void {
		if (event.type === "action") {
			if (event.id === "model" || event.id === "shortcut")
				this.finish(event.id);
			else if (event.id === "close" || event.id === "cancel")
				this.finish("close");
			else if (event.id === "cycle") this.cycle();
			return;
		}
		const index = this.items.findIndex((item) => item.id === event.item);
		if (event.block !== "settings" || index < 0) return;
		this.focus(index);
		if (event.type === "activate") this.cycle();
	}
}
