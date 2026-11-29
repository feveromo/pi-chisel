// Host boundary for the OMP build (branch `main`).
//
// Every other file in src/ except host-tui.ts and host-native.ts is shared
// byte-for-byte with the native Pi build on `pi`. Keep host package imports and
// host-specific behavior here (and in host-tui.ts, this build's widget layer,
// and host-native.ts, its Tern sheets) so shared changes can be copied between
// branches unchanged.
import {
	type Api,
	type AssistantMessageEventStream,
	type Context,
	type Effort,
	type Model,
	streamSimple,
	type UserMessage,
} from "@oh-my-pi/pi-ai";
import type {
	ExtensionContext,
	KeybindingsConfig,
	ModelRegistry,
	SessionEntry,
	ExtensionTheme as Theme,
} from "@oh-my-pi/pi-coding-agent";
import { signal } from "@oh-my-pi/pi-tui";
import { nativeSheet } from "./host-native.ts";
import {
	CancellableLoader,
	type Component,
	type Focusable,
	type SelectListTheme,
	type TUI,
	truncateToWidth,
} from "./host-tui.ts";

export type {
	Api,
	AssistantMessage,
	AssistantMessageEventStream,
	Context,
	Model,
	UserMessage,
} from "@oh-my-pi/pi-ai";
/** The theme OMP hands extension views: pi-tui's theme plus `bold` and friends. */
export type { ExtensionTheme as Theme } from "@oh-my-pi/pi-coding-agent";
export {
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
	getAgentDir,
	type Keybinding,
	type KeybindingsConfig,
	type KeyId,
	type ModelRegistry,
	type SessionEntry,
} from "@oh-my-pi/pi-coding-agent";
export {
	type Component,
	Container,
	decodePrintableKey,
	type Focusable,
	fuzzyFilter,
	getKeybindings,
	getSettingsListTheme,
	Input,
	matchesKey,
	type SelectItem,
	SelectList,
	type SettingItem,
	SettingsList,
	Spacer,
	Text,
	type TUI,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "./host-tui.ts";

export const HOST_NAME = "OMP";

/** Entries on the active session branch. */
export function sessionEntries(
	ctx: Pick<ExtensionContext, "sessionManager">,
): SessionEntry[] {
	return ctx.sessionManager.getBranch();
}

export function systemPromptText(
	ctx: Pick<ExtensionContext, "getSystemPrompt">,
): string {
	return ctx.getSystemPrompt().join("\n\n");
}

export function estimateTextTokens(text: string): number {
	return (Buffer.byteLength(text, "utf8") + 3) >> 2;
}

export function optimizerContext(
	systemPrompt: string,
	message: UserMessage,
): Context {
	return { systemPrompt: [systemPrompt], messages: [message] };
}

/** Truncate one terminal line with a single-column ellipsis. */
export function truncateLine(text: string, width: number): string {
	return truncateToWidth(text, width);
}

export function selectListTheme(theme: Theme): SelectListTheme {
	return {
		selectedPrefix: (text) => theme.fg("accent", text),
		selectedText: (text) => theme.fg("accent", text),
		description: (text) => theme.fg("muted", text),
		scrollInfo: (text) => theme.fg("dim", text),
		noMatch: (text) => theme.fg("warning", text),
	};
}

/** The host keymap as an overlay sees it. */
export interface OverlayKeybindings {
	/** Every action's effective chords, user overrides applied. */
	resolvedBindings(): KeybindingsConfig;
}

export type OverlayFactory<T> = (
	tui: TUI,
	theme: Theme,
	keybindings: OverlayKeybindings,
	done: (result: T) => void,
) => Component;

/** Wider overlays make prompt text harder to read, not easier. */
const OVERLAY_MAX_COLUMNS = 100;
const OVERLAY_MIN_COLUMNS = 52;

/**
 * Show one of Chisel's views over the transcript with keyboard focus,
 * resolving with what it passes to `done`. Where OMP draws natively (Tern), a
 * view that describes itself is drawn as a native sheet (host-native.ts).
 * Otherwise it paints terminal rows: OMP draws extension overlays the full
 * terminal width, so the frame is centred at 72% of the terminal, capped for
 * readability.
 */
export function openOverlay<T>(
	ctx: Pick<ExtensionContext, "ui">,
	factory: OverlayFactory<T>,
): Promise<T> {
	return ctx.ui.custom<T>(
		(ui, theme, keybindings, done) => {
			const revision = signal(0);
			const tui: TUI = {
				requestRender: () => {
					revision.update((n) => n + 1);
					ui.requestRender();
				},
				terminal: {
					get rows() {
						return ui.size().rows;
					},
					get columns() {
						return ui.size().columns;
					},
				},
			};
			// A native sheet has no rows object for OMP to dispose: release the view as it closes.
			let native = false;
			const view = factory(tui, theme, keybindings, (result) => {
				if (native) view.dispose?.();
				done(result);
			});
			if ("focused" in view) (view as Component & Focusable).focused = true;
			const sheet = nativeSheet(view, revision);
			if (sheet) {
				native = true;
				return sheet;
			}
			return {
				render(width: number): string[] {
					const frame = Math.min(
						width,
						Math.max(
							OVERLAY_MIN_COLUMNS,
							Math.min(
								OVERLAY_MAX_COLUMNS,
								Math.floor(ui.size().columns * 0.72),
							),
						),
					);
					const indent = " ".repeat(Math.floor((width - frame) / 2));
					return view.render(frame).map((row) => `${indent}${row}`);
				},
				handleInput: (data: string) => view.handleInput?.(data),
				dispose: () => view.dispose?.(),
			};
		},
		{ overlay: true },
	);
}

export function createProgressLoader(
	tui: TUI,
	spinnerColor: (text: string) => string,
	messageColor: (text: string) => string,
	message: string,
	frames: string[],
): CancellableLoader {
	return new CancellableLoader(
		tui,
		spinnerColor,
		messageColor,
		message,
		frames,
	);
}

export interface OptimizerStreamOptions {
	signal: AbortSignal;
	maxTokens: number;
	timeoutMs: number;
}

function lowestReasoningEffort(model: Model<Api>): Effort | undefined {
	if (!model.reasoning) return undefined;
	return model.thinking?.efforts[0];
}

/**
 * Start the side-channel optimizer request with OMP's session-sticky API-key
 * resolver and the model's fully resolved header chain.
 */
export async function streamOptimizerModel(
	model: Model<Api>,
	modelRegistry: ModelRegistry,
	context: Context,
	options: OptimizerStreamOptions,
): Promise<AssistantMessageEventStream> {
	if (!modelRegistry.hasProvider(model.provider))
		throw new Error(`OMP no longer has provider “${model.provider}”.`);
	const baseUrl =
		modelRegistry.getProviderBaseUrl(model.provider) ?? model.baseUrl;
	const requestModel = baseUrl ? { ...model, baseUrl } : model;
	const sessionId = crypto.randomUUID();
	if (
		!(await modelRegistry.getApiKey(requestModel, sessionId, {
			signal: options.signal,
		}))
	)
		throw new Error(`No API key found for "${model.provider}"`);
	const headers = await modelRegistry.resolveModelHeaders(
		requestModel,
		options.signal,
	);
	const reasoning = lowestReasoningEffort(requestModel);
	return streamSimple(requestModel, context, {
		...(model.reasoning ? {} : { temperature: 0.2 }),
		...(reasoning ? { reasoning } : {}),
		apiKey: modelRegistry.resolver(requestModel, sessionId),
		...(headers ? { headers } : {}),
		signal: options.signal,
		maxTokens: options.maxTokens,
		cacheRetention: "none",
		sessionId,
		codexSseMaxAttempts: 1,
	});
}
