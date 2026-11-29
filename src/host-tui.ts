// OMP-only widget layer, reached through host.ts (branch `main`).
//
// OMP 19.2 replaced pi-tui's component library with reactive nodes; extension
// views now return nodes or a plain `{ render(width) }` rows object. Chisel's
// shared UI is built from row components, so this file keeps the slice of the
// old component API it uses, on OMP's own key decoder, keymap and width helpers.
import {
	canonicalKeyId,
	getKeybindings as hostKeybindings,
	type Keybinding,
	type KeyId,
} from "@oh-my-pi/pi-coding-agent";
import type { KeyEvent } from "@oh-my-pi/pi-tui";
import { decodeInput } from "@oh-my-pi/pi-tui/driver/input/decoder";
import { truncate, visibleWidth, wrap } from "@oh-my-pi/pi-tui/text/width";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";

export { fuzzyFilter } from "@oh-my-pi/pi-coding-agent/utils/fuzzy";
export { visibleWidth };

export interface Component {
	render(width: number): string[];
	/** Raw terminal bytes of one key, or a bracketed paste. */
	handleInput?(data: string): void;
	invalidate?(): void;
	dispose?(): void;
}

export interface Focusable {
	focused: boolean;
}

/** What Chisel's components need from the host UI. */
export interface TUI {
	requestRender(): void;
	readonly terminal?: { readonly rows: number; readonly columns: number };
}

export function truncateToWidth(
	text: string,
	width: number,
	ellipsis = "…",
	pad = false,
): string {
	return truncate(text, width, ellipsis, pad);
}

export function wrapTextWithAnsi(text: string, width: number): string[] {
	return wrap(text, width);
}

// Every binding check for one key decodes the same bytes; keep the last answer.
let lastData: string | undefined;
let lastKey: KeyEvent | undefined;

/** The key pressed by `data`, if it is one key press (not a paste or release). */
function keyOf(data: string): KeyEvent | undefined {
	if (data === lastData) return lastKey;
	let key: KeyEvent | undefined;
	for (const event of decodeInput(data)) {
		if (event.type === "key" && event.key.kind !== "release") {
			key = event.key;
			break;
		}
	}
	lastData = data;
	lastKey = key;
	return key;
}

function hasCommandModifier(key: KeyEvent): boolean {
	return key.id
		.split("+")
		.slice(0, -1)
		.some(
			(modifier) =>
				modifier === "ctrl" || modifier === "alt" || modifier === "super",
		);
}

export function matchesKey(data: string, key: KeyId | string): boolean {
	return keyOf(data)?.id === canonicalKeyId(key as KeyId);
}

/** The text a plain (or shifted) printable key types; undefined otherwise. */
export function decodePrintableKey(data: string): string | undefined {
	const key = keyOf(data);
	return key?.text && !hasCommandModifier(key) ? key.text : undefined;
}

/** The session keymap, matched against raw key bytes. */
export interface HostKeybindings {
	matches(data: string, binding: Keybinding): boolean;
	getKeys(binding: Keybinding): KeyId[];
}

export function getKeybindings(): HostKeybindings {
	const keymap = hostKeybindings();
	return {
		matches: (data, binding) => {
			const key = keyOf(data);
			return key !== undefined && keymap.matches(key, binding);
		},
		getKeys: (binding) => keymap.keysFor(binding),
	};
}

export class Container implements Component {
	protected children: Component[] = [];

	addChild(component: Component): void {
		this.children.push(component);
	}

	clear(): void {
		this.children = [];
	}

	render(width: number): string[] {
		return this.children.flatMap((child) => child.render(width));
	}

	invalidate(): void {
		for (const child of this.children) child.invalidate?.();
	}
}

export class Text implements Component {
	constructor(
		private text = "",
		private readonly paddingX = 1,
		private readonly paddingY = 1,
	) {}

	setText(text: string): void {
		this.text = text;
	}

	render(width: number): string[] {
		if (!this.text.trim()) return [];
		const pad = " ".repeat(this.paddingX);
		const rows = wrap(this.text, Math.max(1, width - this.paddingX * 2)).map(
			(row) => `${pad}${row}`,
		);
		const blank = Array.from({ length: this.paddingY }, () => "");
		return [...blank, ...rows, ...blank];
	}
}

export class Spacer implements Component {
	constructor(private readonly lines = 1) {}

	render(): string[] {
		return Array.from({ length: this.lines }, () => "");
	}
}

/** First visible index of a `rows`-tall window that keeps `index` near its middle. */
function windowStart(index: number, total: number, rows: number): number {
	return Math.max(0, Math.min(index - Math.floor(rows / 2), total - rows));
}

export interface SelectItem {
	value: string;
	label: string;
	description?: string;
}

export interface SelectListTheme {
	selectedPrefix: (text: string) => string;
	selectedText: (text: string) => string;
	description: (text: string) => string;
	scrollInfo: (text: string) => string;
	noMatch: (text: string) => string;
}

export class SelectList implements Component {
	onSelect?: (item: SelectItem) => void;
	onCancel?: () => void;
	private index = 0;

	constructor(
		private readonly items: SelectItem[],
		private readonly maxVisible: number,
		private readonly theme: SelectListTheme,
	) {}

	handleInput(data: string): void {
		const keys = getKeybindings();
		const last = this.items.length - 1;
		if (keys.matches(data, "tui.select.cancel")) this.onCancel?.();
		else if (last < 0) return;
		else if (keys.matches(data, "tui.select.up"))
			this.index = this.index === 0 ? last : this.index - 1;
		else if (keys.matches(data, "tui.select.down"))
			this.index = this.index === last ? 0 : this.index + 1;
		else if (keys.matches(data, "tui.select.pageUp"))
			this.index = Math.max(0, this.index - this.maxVisible);
		else if (keys.matches(data, "tui.select.pageDown"))
			this.index = Math.min(last, this.index + this.maxVisible);
		else if (matchesKey(data, "home")) this.index = 0;
		else if (matchesKey(data, "end")) this.index = last;
		else if (keys.matches(data, "tui.select.confirm")) {
			const item = this.items[this.index];
			if (item) this.onSelect?.(item);
		}
	}

	getSelectedItem(): SelectItem | null {
		return this.items[this.index] ?? null;
	}

	setSelectedIndex(index: number): void {
		this.index = Math.max(0, Math.min(this.items.length - 1, index));
	}

	render(width: number): string[] {
		const total = this.items.length;
		if (total === 0) return [this.theme.noMatch(truncate("  No items", width))];
		const rows = Math.max(1, Math.min(this.maxVisible, total));
		const start = windowStart(this.index, total, rows);
		const lines = this.items.slice(start, start + rows).map((item, offset) => {
			const selected = start + offset === this.index;
			const label = truncate(item.label, Math.max(1, width - 2));
			const row = selected
				? `${this.theme.selectedPrefix("→ ")}${this.theme.selectedText(label)}`
				: `  ${label}`;
			const room = width - 4 - visibleWidth(label);
			return item.description && room > 0
				? `${row}  ${this.theme.description(truncate(item.description, room))}`
				: row;
		});
		if (total > rows)
			lines.push(
				this.theme.scrollInfo(
					truncate(`  (${this.index + 1}/${total})`, width),
				),
			);
		return lines;
	}
}

export interface SettingItem {
	id: string;
	label: string;
	description?: string;
	currentValue: string;
	/** Enter or Space cycles through these. */
	values?: string[];
}

export interface SettingsListTheme {
	label: (text: string, selected: boolean) => string;
	value: (text: string, selected: boolean) => string;
	description: (text: string) => string;
	cursor: string;
	hint: (text: string) => string;
}

export function getSettingsListTheme(): SettingsListTheme {
	const theme = currentTheme();
	return {
		label: (text, selected) => theme.fg(selected ? "accent" : "text", text),
		value: (text, selected) => theme.fg(selected ? "accent" : "muted", text),
		description: (text) => theme.fg("dim", text),
		cursor: theme.fg("accent", "→ "),
		hint: (text) => theme.fg("dim", text),
	};
}

export class SettingsList implements Component {
	private index = 0;

	constructor(
		private readonly items: SettingItem[],
		private readonly maxVisible: number,
		private readonly theme: SettingsListTheme,
		private readonly onChange: (id: string, value: string) => void,
		private readonly onCancel: () => void,
	) {}

	handleInput(data: string): void {
		const keys = getKeybindings();
		const last = this.items.length - 1;
		if (keys.matches(data, "tui.select.cancel")) this.onCancel();
		else if (last < 0) return;
		else if (keys.matches(data, "tui.select.up"))
			this.index = this.index === 0 ? last : this.index - 1;
		else if (keys.matches(data, "tui.select.down"))
			this.index = this.index === last ? 0 : this.index + 1;
		else if (
			keys.matches(data, "tui.select.confirm") ||
			matchesKey(data, "space")
		) {
			const item = this.items[this.index];
			const values = item?.values;
			if (!item || !values?.length) return;
			const next =
				values[(values.indexOf(item.currentValue) + 1) % values.length] ??
				item.currentValue;
			item.currentValue = next;
			this.onChange(item.id, next);
		}
	}

	/** Move the cursor to the item with `id`. */
	selectItem(id: string): void {
		const index = this.items.findIndex((item) => item.id === id);
		if (index >= 0) this.index = index;
	}

	updateValue(id: string, value: string): void {
		const item = this.items.find((candidate) => candidate.id === id);
		if (item) item.currentValue = value;
	}

	render(width: number): string[] {
		const total = this.items.length;
		const rows = Math.max(1, Math.min(this.maxVisible, total));
		const start = windowStart(this.index, total, rows);
		const labelWidth = Math.max(
			0,
			...this.items.map((item) => visibleWidth(item.label)),
		);
		const lines = this.items.slice(start, start + rows).map((item, offset) => {
			const selected = start + offset === this.index;
			const label = item.label.padEnd(
				labelWidth + item.label.length - visibleWidth(item.label),
			);
			return truncate(
				`${selected ? this.theme.cursor : "  "}${this.theme.label(label, selected)}  ${this.theme.value(item.currentValue, selected)}`,
				width,
			);
		});
		if (total > rows)
			lines.push(
				this.theme.hint(truncate(`  (${this.index + 1}/${total})`, width)),
			);
		const description = this.items[this.index]?.description;
		if (description)
			lines.push(
				"",
				...wrap(description, Math.max(1, width - 2)).map(
					(row) => `  ${this.theme.description(row)}`,
				),
			);
		lines.push(
			"",
			this.theme.hint(truncate("  enter/space change value", width)),
		);
		return lines;
	}
}

/** One-line text field. */
export class Input implements Component, Focusable {
	focused = false;
	private chars: string[] = [];
	private cursor = 0;

	getValue(): string {
		return this.chars.join("");
	}

	setValue(value: string): void {
		this.chars = Array.from(value);
		this.cursor = this.chars.length;
	}

	handleInput(data: string): void {
		for (const event of decodeInput(data)) {
			if (event.type === "paste")
				this.insert(event.paste.text.replace(/[\r\n\t]+/g, " "));
			else if (event.type === "key" && event.key.kind !== "release")
				this.edit(event.key);
		}
	}

	private insert(text: string): void {
		const inserted = Array.from(text);
		this.chars.splice(this.cursor, 0, ...inserted);
		this.cursor += inserted.length;
	}

	private deleteRange(from: number, to: number): void {
		this.chars.splice(from, to - from);
		this.cursor = from;
	}

	private edit(key: KeyEvent): void {
		switch (key.id) {
			case "backspace":
			case "ctrl+h":
				if (this.cursor > 0) this.deleteRange(this.cursor - 1, this.cursor);
				return;
			case "delete":
			case "ctrl+d":
				this.chars.splice(this.cursor, 1);
				return;
			case "left":
			case "ctrl+b":
				this.cursor = Math.max(0, this.cursor - 1);
				return;
			case "right":
			case "ctrl+f":
				this.cursor = Math.min(this.chars.length, this.cursor + 1);
				return;
			case "home":
			case "ctrl+a":
				this.cursor = 0;
				return;
			case "end":
			case "ctrl+e":
				this.cursor = this.chars.length;
				return;
			case "ctrl+u":
				this.deleteRange(0, this.cursor);
				return;
			case "ctrl+k":
				this.chars.length = this.cursor;
				return;
			case "ctrl+w":
			case "alt+backspace": {
				let start = this.cursor;
				while (start > 0 && this.chars[start - 1] === " ") start -= 1;
				while (start > 0 && this.chars[start - 1] !== " ") start -= 1;
				this.deleteRange(start, this.cursor);
				return;
			}
		}
		if (key.text && !hasCommandModifier(key)) this.insert(key.text);
	}

	render(width: number): string[] {
		const prompt = "> ";
		const room = Math.max(1, width - prompt.length - 1);
		const start = Math.max(0, this.cursor - room + 1);
		const before = this.chars.slice(start, this.cursor).join("");
		const at = this.chars[this.cursor] ?? " ";
		const after = this.chars.slice(this.cursor + 1, start + room).join("");
		const cursor = this.focused ? `\x1b[7m${at}\x1b[27m` : at;
		return [truncate(`${prompt}${before}${cursor}${after}`, width)];
	}
}

const DEFAULT_SPINNER_FRAMES = [
	"⠋",
	"⠙",
	"⠹",
	"⠸",
	"⠼",
	"⠴",
	"⠦",
	"⠧",
	"⠇",
	"⠏",
];
const SPINNER_INTERVAL_MS = 80;

/** A spinner and message; the cancel binding aborts `signal` and calls `onAbort`. */
export class CancellableLoader implements Component {
	onAbort?: () => void;
	private readonly controller = new AbortController();
	private readonly frames: string[];
	private frame = 0;
	private timer: NodeJS.Timeout | undefined;

	constructor(
		private readonly tui: TUI,
		private readonly spinnerColor: (text: string) => string,
		private readonly messageColor: (text: string) => string,
		private message = "Loading…",
		frames?: string[],
	) {
		this.frames = frames?.length ? frames : DEFAULT_SPINNER_FRAMES;
		this.timer = setInterval(() => {
			this.frame = (this.frame + 1) % this.frames.length;
			this.tui.requestRender();
		}, SPINNER_INTERVAL_MS);
		this.timer.unref?.();
	}

	get signal(): AbortSignal {
		return this.controller.signal;
	}

	get aborted(): boolean {
		return this.controller.signal.aborted;
	}

	setMessage(message: string): void {
		this.message = message;
		this.tui.requestRender();
	}

	handleInput(data: string): void {
		if (getKeybindings().matches(data, "tui.select.cancel")) {
			this.controller.abort();
			this.onAbort?.();
		}
	}

	render(width: number): string[] {
		const spinner = this.frames[this.frame] ?? "";
		return [
			"",
			truncate(
				` ${this.spinnerColor(spinner)} ${this.messageColor(this.message)}`,
				width,
			),
		];
	}

	invalidate(): void {}

	stop(): void {
		clearInterval(this.timer);
		this.timer = undefined;
	}

	dispose(): void {
		this.stop();
	}
}
