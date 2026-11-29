// OMP-only native sheets, reached through host.ts (branch `main`).
//
// A Tern terminal draws OMP's UI nodes itself. A rows object reaches it as a
// terminal snippet painted at the pane's full width inside a sheet of Tern's
// own, so Chisel's framed rows land off-centre, clipped and boxed twice. A view
// that describes itself (ui/sheet.ts) is drawn here as nodes instead: Tern
// sizes, wraps and scrolls the sheet, and pointer input comes back as sheet
// events. Keys still reach the view's `handleInput`, as in terminal rows.
import {
	computed,
	type JSX,
	jsx,
	type KeyEvent,
	nativeRendering,
	type PasteEvent,
	type ScrollRequest,
	type Signal,
	signal,
	type UiNode,
} from "@oh-my-pi/pi-tui";
import { type Component, getKeybindings, matchesKey } from "./host-tui.ts";
import {
	isSheetView,
	type Sheet,
	type SheetAction,
	type SheetBlock,
	type SheetEvent,
	type SheetSpan,
	type SheetView,
} from "./ui/sheet.ts";

type Tag = keyof JSX.IntrinsicElements;
type Scroll = ScrollRequest["by"];

function el<K extends Tag>(kind: K, props: JSX.IntrinsicElements[K]): UiNode {
	return jsx(kind, props as Readonly<Record<string, unknown>>) as UiNode;
}

/** Sheet spans as wire spans; the tones are span style tokens of the same name. */
function spansOf(spans: readonly SheetSpan[]): { t: string; s?: string }[] {
	return spans
		.filter((span) => span.text !== "")
		.map((span) =>
			span.tone ? { t: span.text, s: span.tone } : { t: span.text },
		);
}

/** `ctrl+g` as the keycaps `["ctrl", "g"]`. */
function keycaps(key: string | undefined): string[] {
	return key ? key.split("+") : [];
}

function scrollFor(
	data: string,
	keys: Sheet["scrollKeys"],
): Scroll | undefined {
	if (keys === "none") return undefined;
	const bindings = getKeybindings();
	if (bindings.matches(data, "tui.select.pageUp")) return "page-up";
	if (bindings.matches(data, "tui.select.pageDown")) return "page-down";
	if (keys === "pages") return undefined;
	if (bindings.matches(data, "tui.select.up")) return "line-up";
	if (bindings.matches(data, "tui.select.down")) return "line-down";
	if (matchesKey(data, "home")) return "start";
	if (matchesKey(data, "end")) return "end";
	return undefined;
}

function button(action: SheetAction): UiNode {
	return el("button", {
		key: action.id,
		text: action.label,
		keys: keycaps(action.key),
		variant: action.variant ?? "default",
		size: "sm",
		actions: { click: action.id },
	});
}

function blockNode(
	block: SheetBlock,
	act: (event: SheetEvent) => void,
): UiNode {
	switch (block.kind) {
		case "line":
		case "prose":
			return el("text", {
				key: block.key,
				spans: spansOf(block.spans),
				wrap: "word",
			});
		case "tabs":
			return el("row", {
				key: block.key,
				gap: "md",
				align: "center",
				justify: "between",
				wrap: true,
				children: [
					el("tabs", {
						key: "tabs",
						items: block.items.map((item) => ({
							id: item.id,
							label: item.label,
						})),
						active: block.active,
						variant: "segmented",
						onSelect: (item) => act({ type: "select", block: block.key, item }),
					}),
					block.aside?.length
						? el("text", {
								key: "aside",
								spans: spansOf(block.aside),
								wrap: "none",
							})
						: null,
				],
			});
		case "changes":
			if (block.hunks.length === 0)
				return el("text", {
					key: block.key,
					spans: [{ t: block.empty, s: "muted" }],
					wrap: "word",
				});
			return el("col", {
				key: block.key,
				gap: "md",
				children: block.hunks.map((hunk, index) => {
					const focused = block.moves > 0 && index === block.focus;
					return el("col", {
						key: `change-${index}`,
						gap: "xs",
						...(focused
							? { reveal: { at: "start" as const, n: block.moves } }
							: {}),
						children: [
							el("text", {
								key: "label",
								spans: [
									{
										t: `Change ${index + 1} of ${block.hunks.length}`,
										s: focused ? "accent strong" : "muted",
									},
								],
							}),
							el("text", { key: "text", spans: spansOf(hunk), wrap: "word" }),
						],
					});
				}),
			});
		case "list":
			return el("list", {
				key: block.key,
				selected: block.selected ?? null,
				empty: block.empty,
				max: { lines: block.rows },
				onSelect: (item) => act({ type: "select", block: block.key, item }),
				onActivate: (item) => act({ type: "activate", block: block.key, item }),
				children: block.items.map((item) =>
					el("item", {
						key: item.id,
						label: item.label,
						...(item.detail ? { detail: item.detail } : {}),
						...(item.value ? { value: item.value } : {}),
						...(item.key ? { hint: keycaps(item.key) } : {}),
					}),
				),
			});
		case "progress":
			return el("spinner", { key: block.key, label: block.label });
		case "search":
			return el("card", {
				key: block.key,
				children: el("text", {
					key: "query",
					spans: block.query
						? [{ t: block.query }, { t: "▏", s: "accent" }]
						: [{ t: block.placeholder, s: "muted" }],
					wrap: "none",
					truncate: "start",
				}),
			});
		case "excerpt":
			return el("col", {
				key: block.key,
				gap: "xs",
				children: [
					el("text", {
						key: "title",
						spans: spansOf(block.title),
						wrap: "word",
					}),
					el("code", {
						key: "text",
						text: block.text,
						wrap: true,
						preview: { lines: 10 },
					}),
				],
			});
	}
}

function footerNodes(sheet: Sheet): UiNode[] {
	const secondary = sheet.actions.filter((action) => action.secondary);
	const main = sheet.actions.filter((action) => !action.secondary);
	const nodes: UiNode[] = [];
	if (sheet.footnote?.length)
		nodes.push(
			el("text", {
				key: "footnote",
				spans: spansOf(sheet.footnote),
				wrap: "word",
			}),
		);
	nodes.push(
		el("row", {
			key: "actions",
			gap: "sm",
			align: "center",
			wrap: true,
			children: [
				secondary.length
					? el("buttons", { key: "more", children: secondary.map(button) })
					: null,
				el("spacer", { key: "gap", grow: 1 }),
				el("buttons", { key: "main", children: main.map(button) }),
			],
		}),
	);
	return nodes;
}

/**
 * `view` as a native sheet when OMP draws natively and the view describes
 * itself; undefined otherwise (draw its terminal rows). `revision` is bumped
 * whenever the view asks to redraw.
 */
export function nativeSheet(
	view: Component,
	revision: Signal<number>,
): UiNode | undefined {
	if (!nativeRendering() || !isSheetView(view)) return undefined;
	return sheetNode(view, revision);
}

function sheetNode(
	view: Component & SheetView,
	revision: Signal<number>,
): UiNode {
	// Redescribed on every redraw request; nodes rebuild only when it changed.
	const sheet = computed(
		() => {
			revision();
			return view.describe();
		},
		{ equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
	);
	const scroll = signal<ScrollRequest | undefined>(undefined);
	const scrollBy = (by: Scroll): void =>
		scroll.set({ by, n: (scroll.peek()?.n ?? 0) + 1 });
	let page = sheet().page;
	const changed = (): void => {
		revision.update((n) => n + 1);
		const next = sheet().page;
		if (next === page) return;
		page = next;
		scrollBy("start");
	};
	const act = (event: SheetEvent): void => {
		view.act(event);
		changed();
	};
	const input = (data: string): boolean => {
		view.handleInput?.(data);
		changed();
		return true;
	};
	const body = el("col", {
		key: "sheet",
		gap: "md",
		scroll: () => scroll(),
		children: () => {
			const current = sheet();
			return [
				...current.blocks.map((block) => blockNode(block, act)),
				...footerNodes(current),
			];
		},
	});
	// The handlers sit on the sheet itself, not its body: Tern focuses the body
	// and keys bubble up to here, while OMP's rows renderer (after a terminal
	// that claimed to be Tern never confirms it) focuses the sheet.
	return el("overlay", {
		key: "chisel",
		anchor: "bottom",
		size: () => sheet().size,
		modal: true,
		head: () => {
			const { title, subtitle } = sheet();
			return subtitle
				? [{ t: title }, { t: ` · ${subtitle}`, s: "muted" }]
				: [{ t: title }];
		},
		onKey: (key: KeyEvent) => {
			if (key.kind === "release") return false;
			const by = scrollFor(key.raw, sheet().scrollKeys);
			if (!by) return input(key.raw);
			scrollBy(by);
			return true;
		},
		// Bracketed paste, as the raw bytes `handleInput` receives in terminal rows.
		onPaste: (paste: PasteEvent) => input(`\x1b[200~${paste.text}\x1b[201~`),
		// A button's click, or Tern closing the sheet (`close`).
		onAction: (id) =>
			act({ type: "action", id: id === "close" ? "cancel" : id }),
		children: body,
	});
}
