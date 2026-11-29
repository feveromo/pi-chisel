# Pi Chisel architecture on OMP

This document covers Pi Chisel's secondary OMP integration. The native Pi implementation and its verified Pi-specific architecture are maintained on the [`pi` branch](https://github.com/feveromo/pi-chisel/tree/pi).

The OMP integration is tested against OMP `19.2.0`. Source references below are relative to `node_modules/@oh-my-pi/pi-coding-agent` unless another package is named.

## Plugin discovery and lifetime

OMP packages declare extension entry points in the `omp.extensions` package manifest field. This repository exposes `./src/prompt-optimizer.ts`, uses the `omp-plugin` keyword, and can be linked in place with `omp plugin link .`.

`src/extensibility/plugins/types.ts` defines the plugin manifest, while `src/extensibility/extensions/loader.ts` loads the TypeScript factory and binds one `ExtensionAPI` to the active session. `src/extensibility/extensions/types.ts` defines command, shortcut, event, context, and UI contracts.

Chisel's factory in `src/prompt-optimizer.ts` performs only bounded setup:

- Load and validate the local optimizer configuration.
- Register one shortcut and five slash commands, including an explicit pre-send inspector entry point.
- Construct one controller that owns invocation and replacement state.
- Dispose that controller on `session_shutdown`.

No provider request or persistent UI starts during extension loading. Reloading OMP creates a new extension instance; shutdown aborts any active request and dismisses its overlay.

## Keyboard dispatch and editor access

`ExtensionAPI.registerShortcut()` is OMP's public shortcut boundary. Chisel registers the configured `KeyId`, whose default is `ctrl+shift+k`. The settings overlay receives OMP's resolved keybinding map, normalizes modifier order, and rejects a conflict before persisting a replacement shortcut. OMP still performs the final registration-time conflict check against other extensions.

Chisel's overlays match `tui.select.confirm`, `cancel`, `up`, `down`, `pageUp`, and `pageDown` through the host `KeybindingsManager` (`src/ui/keys.ts`) and render hints from the currently bound keys. Single-letter review actions and Tab remain fixed.

`ExtensionUIContext.getEditorText()` and `setEditorText()` expose the whole unsent draft. OMP does not expose a cursor position, selection range, or replace-selection operation through the extension context, so Chisel intentionally optimizes the whole editor buffer. It does not intercept terminal input or patch OMP's editor.

The shortcut captures the editor text without submitting it. The slash-command fallback accepts the draft as its argument because entering a slash command has already replaced the editor contents.

## Native temporary UI

`ctx.ui.custom(factory, { overlay: true })` temporarily gives an extension view focus. Chisel uses OMP's overlay compositor rather than replacing the chat layout or installing a widget. Every view opens through `openOverlay()` in `src/host.ts`, which hands the shared components a `TUI` (`requestRender()` and the terminal size). In a plain terminal it returns them to OMP as a `{ render, handleInput, dispose }` rows object.

In a Tern terminal OMP draws UI nodes natively, and a rows object would land as a terminal snippet inside Tern's own sheet: off-centre, clipped, and framed twice. So every view also describes itself as data (`describe()` and `act()`, typed in `src/ui/sheet.ts`), and `src/host-native.ts` draws that description as a native Tern sheet: tabs, lists, word-level changes, excerpts, and keyed buttons that Tern sizes, wraps, and scrolls. Keys still reach the view's `handleInput`, and clicks come back through `act()`, so both paths run the same view logic.

OMP 19.2 replaced pi-tui's component library with reactive nodes, so the row widgets the shared UI uses live in `src/host-tui.ts`, built on OMP's own exports:

- `@oh-my-pi/pi-tui`: the input decoder (`driver/input/decoder`) behind key matching and printable-key decoding, `text/width` truncation and wrapping, and the active theme for settings-list styling.
- `@oh-my-pi/pi-coding-agent`: the session `KeybindingsManager`, `canonicalKeyId`, `utils/fuzzy`, the `ExtensionTheme` views receive, extension context types, and model registry types.

On top of those, `host-tui.ts` provides `Container`, `Text`, `Spacer`, `Input`, `SelectList`, `SettingsList`, and `CancellableLoader` with the small API the shared code calls.

All views are transient and share one rounded frame (`src/ui/frame.ts`) with the title set into the top border. OMP draws extension overlays the full terminal width, so `openOverlay()` centres the frame at 72% of the terminal, between 52 and 100 columns, so prompt text stays readable. Generation shows **Chisel · working**; review shows **Fresh off the Chisel**; replacement shows **Chiseled draft ready**. Escape reaches the focused component, aborts the provider stream, and resolves the custom UI call without changing the editor.

## Grounding context

The OMP context exposes `cwd`, `getSystemPrompt()`, `isProjectTrusted()`, and a read-only `sessionManager`. Chisel uses those public APIs only.

Grounding has two independently bounded layers:

1. **Workspace evidence.** `src/project-context.ts` finds a project root from the active working directory and collects a small manifest summary, README excerpt, top-level landmarks, branch name, and explicit in-project guidance blocks already present in OMP's system prompt. The generated identity uses project-relative paths, and guidance files outside the detected project root are excluded. In an untrusted project (`isProjectTrusted()` is false), only workspace identity is used and project files are not read. Context mode `none` remains the hard opt-out for workspace and session transmission.
2. **Active-branch evidence.** `sessionManager.getBranch()` supplies the current branch. `src/context-builder.ts` retains visible user and assistant text plus compaction and branch summaries (including materialized retained dialogue when present). `auto` matches draft terms/references and retains the user instruction behind a matching assistant reply. User sources are allocated first, with the newest relevant user turn ahead of older turns; assistant commentary cannot evict them. `recent` removes the relevance filter, not the user priority. Brevity alone no longer expands the conversation budget.
3. **Explicit tool excerpts.** Only paired completed results for a small built-in-tool allowlist in the last 64 entries are considered. At most eight candidates are offered, each capped at 240 estimated tokens; none are initially selected. The inspector allows at most three results / 512 tokens total, still inside the existing context budget. No tools are exposed to the optimizer. Unknown tools, hidden entries, arbitrary arguments/details, and recognizable credential-file targets remain excluded. This is not exhaustive secret detection.

`src/evidence.ts` selects whole sentences/lines, prioritizing constraint-bearing units and matching references. Omission markers are explicit; indivisible units that do not fit can be omitted instead of silently splicing away a negation. Source IDs, kinds, labels, exact bounded text, and truncation flags survive into review. Lexical matching and English constraint cues are heuristics, not semantic guarantees.

`estimateTextTokens()` in `src/host.ts` uses an approximate UTF-8-bytes/4 estimate on OMP. The exact original, revision candidate/feedback, output allowance, request framing, and provider margin are reserved first. Whole sources are removed before any user-controlled request text is truncated. Models with missing context metadata retain bounded defaults.

## Model selection and provider invocation

`ExtensionContext.modelRegistry` is OMP's live registry. Chisel's model picker reads `getAvailable()` and displays provider, model ID, and model name. A saved pin is only a `{ provider, id }` preference; it never switches the main session model.

`src/model-client.ts` builds and validates one transcript-isolated request; `streamOptimizerModel()` in `src/host.ts` starts it through canonical `@oh-my-pi/pi-ai` APIs:

1. Verify that OMP still has the selected provider, and apply its configured base URL.
2. Fail early with a readable error when `modelRegistry.getApiKey()` finds no credential.
3. Await `modelRegistry.resolveModelHeaders()` for the model's complete configured header chain (OMP 18 resolves headers asynchronously), and obtain a session-sticky `ApiKeyResolver` with `modelRegistry.resolver(model, sessionId)`.
4. Build a `Context` containing the optimizer system instruction and one user message with explicit evidence and draft boundaries.
5. Call `streamSimple()` with a fresh UUID session ID, `cacheRetention: "none"`, an abort signal, and the computed output limit. Revisions contain the original, candidate, and explicit editing feedback as separate sections.
6. Consume text events until the terminal assistant message, then reject empty, malformed, truncated, or errored output. At every intensity an unchanged response is a successful no-op, preserving the exact original bytes.

This path does not call the main agent loop, append session entries, expose tools, or mutate the active model. OMP owns credential refresh and provider dispatch. Chisel only receives the resolved stream events.

OMP's source-loaded extension graph and bundled host currently keep separate custom-API registries. Production providers are built into OMP and are unaffected. The PTY faux-provider fixture explicitly registers its deterministic stream in both registries so the isolated and configured smoke paths exercise the same Chisel boundary. OMP 18 prepends `<system-reminder>` blocks to user turns; the fixture strips them before echoing the submitted draft.

## Host boundary

`src/host.ts` (and, on `main`, its widget layer `src/host-tui.ts` and its Tern sheets in `src/host-native.ts`) are the only source files that differ from the native Pi build on the `pi` branch. `host.ts` re-exports the host packages used by shared code and implements the host-specific pieces: session entries, system prompt text, token estimation, request context shape, overlay opening and sizing, select-list theme, loader construction, line truncation, and the optimizer model call. Every other file under `src/` must stay byte-identical across branches.

## Review, inspection, and revision state

The default shortcut generates immediately. `inspectContext: true` or `/chisel-context <draft>` opens `src/ui/context.ts` before any provider call. The inspector previews the same bounded source text used by request construction (terminal-sanitized for display), and names the provider/model. Escape from initial preflight sends nothing. Review's **C** control edits the next request and explicitly warns that previous requests cannot be unsent.

`src/workflow.ts` freezes the eligible context inventory for one invocation. Source exclusions are not replenished and survive a failed retry or candidate-history navigation. A reduced model/revision budget requires inspection before transmission; it never silently changes approved excerpts. Tools require explicit selection and cannot displace user intent to make room. Source inclusion does not establish factual correctness or model attribution.

The review offers focused diff regions with next/previous navigation, full original/rewrite views, context inspection, feedback-driven retry, manual editing, model switching, and one previous candidate. View and scroll state persist across dialogs. A candidate stores its text, actual model, supplied sources, and feedback independently of the next request's source selection. Errors/cancellation retain the previous candidate and its provenance. All revision/context state is in memory, not settings or transcript entries.

The instruction treats context as evidence, not permission for a different goal. Light cleans up, Standard clarifies and organizes, and Strong actively enriches rough ideas with relevant context and supporting detail (such as focused investigation or verification for a repair). All intensities preserve request type, uncertainty, voice, literals, conditions, and explicit limits. Strong need not preserve the original brevity or low detail; narrow requests and explicit length limits still win. See [editorial-quality.md](editorial-quality.md) for synthetic contrasts and the human-review rubric; transport tests are not model-quality scores.

## Configuration

OMP's `getAgentDir()` defaults to `~/.omp/agent`. Chisel stores its configuration at:

```text
~/.omp/agent/prompt-optimizer.json
```

`src/config.ts` validates every field and falls back per field rather than trusting parsed JSON. Writes use a same-directory temporary file, mode `0600`, and atomic rename. The file contains UI preferences and an optional model identifier; it never contains credentials or draft text.

Replacement history remains in memory. Persisting the original draft in configuration or transcript metadata would create an unnecessary privacy footprint.

## Replacement invariant

The workflow captures the draft before generation and treats that value as the compare-and-swap precondition:

1. Generate and review without touching the editor.
2. Re-read the editor immediately before acceptance.
3. Replace directly only when the editor still equals the captured draft.
4. If it changed, require an explicit replace, merge-editor, or cancel decision.
5. Record the exact before/after pair after a successful replacement.
6. Recheck the after value before restore; never overwrite later edits silently.
7. After asynchronous conflict/merge dialogs, recheck the editor and invocation lifetime again before writing.

`src/editor-safety.ts` holds the pure decision rule, `src/replacement.ts` applies it through OMP's UI context, and `src/workflow.ts` owns the interactive sequence.

## Verification boundary

The repository verifies three layers:

- `npm test`: deterministic request, grounding, model-selection, UI framing, sanitization, and replacement contracts under Bun's test runner.
- `npm run test:smoke`: the supported OMP TUI in a PTY with isolated Chisel and faux-provider extensions. It exercises shortcut dispatch, cancellation, review modes, replacement, restore safety, and delayed explicit submission.
- `npm run smoke:install`: packs the public payload, installs it into a temporary clean OMP home, verifies OMP discovers the packaged plugin, and repeats the PTY flow against that installed copy.
- `npm run smoke:configured`: confirms the enabled `omp-chisel` plugin resolves to this checkout, checks the effective Ghostty shortcut map, and repeats the PTY flow with the user's configured OMP extensions loaded.

`npm run validate` runs formatting checks, TypeScript, contract tests, a production dependency audit, package inspection, and both portable OMP smoke paths. The configured-runtime smoke is separate because it intentionally depends on the developer's local OMP setup.
