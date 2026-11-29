import type { Theme } from "../host.ts";
import {
	decodePrintableKey,
	type SelectItem,
	SelectList,
	Spacer,
	selectListTheme,
	Text,
	type TUI,
} from "../host.ts";
import {
	FramedContainer,
	HintBar,
	sanitizeForDisplay,
	sanitizeInline,
} from "./frame.ts";
import { bindingKey, bindingLabel, matchesBinding } from "./keys.ts";
import type {
	Sheet,
	SheetAction,
	SheetBlock,
	SheetEvent,
	SheetView,
} from "./sheet.ts";

export interface ChoiceOption {
	value: string;
	label: string;
	description?: string;
	key?: string;
}

export class PromptChoiceComponent
	extends FramedContainer
	implements SheetView
{
	readonly width = 72;
	private readonly list: SelectList;

	constructor(
		private readonly tui: TUI,
		theme: Theme,
		private readonly heading: string,
		private readonly message: string,
		private readonly options: ChoiceOption[],
		private readonly done: (value: string | undefined) => void,
		private readonly escapeLabel = "cancel",
	) {
		super(theme, `✦ ${heading}`);
		this.addChild(
			new Text(theme.fg("text", sanitizeForDisplay(message)), 0, 0),
		);
		this.addChild(new Spacer(1));

		const items: SelectItem[] = options.map((option) => ({
			value: option.value,
			label: sanitizeInline(
				option.key ? `${option.label}  [${option.key}]` : option.label,
			),
			...(option.description
				? { description: sanitizeInline(option.description) }
				: {}),
		}));
		this.list = new SelectList(
			items,
			Math.min(items.length, 8),
			selectListTheme(theme),
		);
		this.list.onSelect = (item) => done(item.value);
		this.list.onCancel = () => done(undefined);
		this.addChild(this.list);
		this.addChild(new Spacer(1));
		this.addChild(
			new HintBar(theme, [
				// A notice's one option has nowhere to move to.
				...(options.length > 1
					? [
							{
								key: `${bindingLabel("tui.select.up")}${bindingLabel("tui.select.down")}`,
								label: "navigate",
							},
						]
					: []),
				{ key: bindingLabel("tui.select.confirm"), label: "select" },
				{ key: bindingLabel("tui.select.cancel"), label: escapeLabel },
			]),
		);

		const quickKeys = new Map<string, string>();
		for (const option of options) {
			if (option.key) quickKeys.set(option.key.toLowerCase(), option.value);
		}
		this.quickSelect = (data: string) => {
			const key = (
				decodePrintableKey(data) ?? (data.length === 1 ? data : "")
			).toLowerCase();
			const value = quickKeys.get(key);
			if (value) done(value);
			return value !== undefined;
		};
	}

	private readonly quickSelect: (data: string) => boolean;

	handleInput(data: string): void {
		if (matchesBinding(data, "tui.select.cancel")) {
			this.list.onCancel?.();
			return;
		}
		if (this.quickSelect(data)) return;
		this.list.handleInput(data);
		this.tui.requestRender();
	}

	describe(): Sheet {
		const confirm = bindingKey("tui.select.confirm");
		const cancel = bindingKey("tui.select.cancel");
		const blocks: SheetBlock[] = [
			{
				kind: "prose",
				key: "message",
				spans: [{ text: sanitizeForDisplay(this.message) }],
			},
		];
		const [only] = this.options;
		const onlyKey = only?.key ?? confirm;
		const selected = this.list.getSelectedItem()?.value;
		let actions: SheetAction[];
		// One option is a notice: its button is the whole answer.
		if (this.options.length === 1 && only)
			actions = [
				{
					id: "only",
					label: sanitizeInline(only.label),
					...(onlyKey ? { key: onlyKey } : {}),
					variant: "primary",
				},
			];
		else {
			blocks.push({
				kind: "list",
				key: "choices",
				items: this.options.map((option) => ({
					id: option.value,
					label: sanitizeInline(option.label),
					...(option.description
						? { detail: sanitizeInline(option.description) }
						: {}),
					...(option.key ? { key: option.key } : {}),
				})),
				...(selected ? { selected } : {}),
				empty: "Nothing to choose.",
				rows: Math.min(this.options.length, 8),
			});
			actions = [
				{
					id: "cancel",
					label: sanitizeInline(this.escapeLabel).replace(/^./, (first) =>
						first.toUpperCase(),
					),
					...(cancel ? { key: cancel } : {}),
					variant: "quiet",
				},
				{
					id: "confirm",
					label: "Select",
					...(confirm ? { key: confirm } : {}),
					variant: "primary",
				},
			];
		}
		return {
			title: `✦ ${sanitizeInline(this.heading)}`,
			size: "md",
			scrollKeys: this.options.length === 1 ? "all" : "none",
			blocks,
			actions,
		};
	}

	act(event: SheetEvent): void {
		if (event.type === "action") {
			if (event.id === "cancel") this.done(undefined);
			else if (event.id === "only") this.done(this.options[0]?.value);
			else if (event.id === "confirm")
				this.done(this.list.getSelectedItem()?.value);
			return;
		}
		const index = this.options.findIndex(
			(option) => option.value === event.item,
		);
		if (event.block !== "choices" || index < 0) return;
		if (event.type === "activate") this.done(event.item);
		else this.list.setSelectedIndex(index);
	}
}
