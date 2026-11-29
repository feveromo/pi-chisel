import { describe, expect, it } from "vitest";

import { bindingLabel } from "../src/ui/keys.ts";

describe("selection key labels", () => {
	it("uses compact labels for the host's default selection keys", () => {
		expect(bindingLabel("tui.select.cancel")).toBe("esc");
		expect(bindingLabel("tui.select.pageUp")).toBe("PgUp");
		expect(bindingLabel("tui.select.pageDown")).toBe("PgDn");
		expect(bindingLabel("tui.select.confirm")).toBe("enter");
	});
});
