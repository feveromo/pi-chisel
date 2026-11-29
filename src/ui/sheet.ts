/**
 * Chisel's views as data, for hosts that draw them natively (OMP in a Tern
 * terminal) instead of painting terminal rows. Every view keeps `render(width)`
 * for terminal rows and says the same thing through `describe()`; the host
 * draws the description in its own sheet and hands clicks back through `act()`.
 * Keys still go to the view's `handleInput`, except the scroll keys a sheet
 * claims (see {@link Sheet.scrollKeys}).
 *
 * Text here is display-safe: views sanitize what they describe.
 */

/** How a run of text reads. `ins`/`del` mark text a rewrite added or removed. */
export type SheetTone =
	| "muted"
	| "dim"
	| "accent"
	| "success"
	| "warning"
	| "error"
	| "strong"
	| "code"
	| "ins"
	| "del";

export interface SheetSpan {
	readonly text: string;
	readonly tone?: SheetTone;
}

export interface SheetItem {
	readonly id: string;
	readonly label: string;
	/** Quieter text after the label. */
	readonly detail?: string;
	/** Text at the row's end, such as a setting's value. */
	readonly value?: string;
	/** The key that picks it, as a key id (`r`, `enter`). */
	readonly key?: string;
}

export type SheetBlock =
	/** Styled text that wraps, such as a status or a warning. */
	| {
			readonly kind: "line";
			readonly key: string;
			readonly spans: readonly SheetSpan[];
	  }
	/** The user's own text (a draft, a rewrite): line breaks kept. */
	| {
			readonly kind: "prose";
			readonly key: string;
			readonly spans: readonly SheetSpan[];
	  }
	/** One choice of several views, with quiet text beside it. */
	| {
			readonly kind: "tabs";
			readonly key: string;
			readonly items: readonly {
				readonly id: string;
				readonly label: string;
			}[];
			readonly active: string;
			readonly aside?: readonly SheetSpan[];
	  }
	/** Word-level changes, one entry per changed passage. */
	| {
			readonly kind: "changes";
			readonly key: string;
			readonly hunks: readonly (readonly SheetSpan[])[];
			/** The passage the change keys moved to. */
			readonly focus: number;
			/** Bumped by each move, so the host scrolls to `focus` again. */
			readonly moves: number;
			readonly empty: string;
	  }
	| {
			readonly kind: "list";
			readonly key: string;
			readonly items: readonly SheetItem[];
			readonly selected?: string;
			readonly empty: string;
			/** Rows shown before the list scrolls. */
			readonly rows: number;
	  }
	| { readonly kind: "progress"; readonly key: string; readonly label: string }
	/** What the user typed to filter a list. */
	| {
			readonly kind: "search";
			readonly key: string;
			readonly query: string;
			readonly placeholder: string;
	  }
	/** A long passage shown clamped, under a heading. */
	| {
			readonly kind: "excerpt";
			readonly key: string;
			readonly title: readonly SheetSpan[];
			readonly text: string;
	  };

export interface SheetAction {
	readonly id: string;
	readonly label: string;
	/** The key that runs it, as a key id or chord (`e`, `enter`, `ctrl+g`). */
	readonly key?: string;
	readonly variant?: "primary" | "quiet";
	/** Kept apart from the main actions, at the start of the footer. */
	readonly secondary?: boolean;
}

export interface Sheet {
	readonly title: string;
	readonly subtitle?: string;
	readonly size: "md" | "lg";
	readonly blocks: readonly SheetBlock[];
	readonly actions: readonly SheetAction[];
	/** Quiet text over the actions. */
	readonly footnote?: readonly SheetSpan[];
	/**
	 * The navigation keys that scroll the sheet: all of them (↑↓, pages,
	 * Home/End), the page keys only, or none (a list takes them).
	 */
	readonly scrollKeys: "all" | "pages" | "none";
	/** What the sheet shows now; a change scrolls it back to the top. */
	readonly page?: string;
}

export type SheetEvent =
	| { readonly type: "action"; readonly id: string }
	/** A pointer moved a list's or tabs' selection (`select`) or picked an item (`activate`). */
	| {
			readonly type: "select" | "activate";
			readonly block: string;
			readonly item: string;
	  };

/** A view that can describe itself as a {@link Sheet}. */
export interface SheetView {
	describe(): Sheet;
	act(event: SheetEvent): void;
}

export function isSheetView(view: object): view is SheetView {
	return (
		"describe" in view &&
		typeof view.describe === "function" &&
		"act" in view &&
		typeof view.act === "function"
	);
}
