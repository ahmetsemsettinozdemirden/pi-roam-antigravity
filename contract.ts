import { type IdOf, nul, obj, viewer } from "@earendil-works/pi-roam/v1";
import { ModelProvider, type ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";
import { messages } from "./messages.ts";
import { antigravityPlugin } from "./plugin.ts";
import { Dashboard, Stored } from "./policy.ts";
/** The pi-ai provider id of Antigravity's models, and the API their requests go through (`agy/provider.ts`). */
export const ANTIGRAVITY_PROVIDER = "antigravity" as ProviderTypeId;
export const ANTIGRAVITY_API = "antigravity-acp";

/** Antigravity as a model provider: one thing, made in Pi by the plugin's server. `agy` owns the sign-in. */
const ProviderV1 = antigravityPlugin.thing("provider", {
	implements: ModelProvider,
	version: 1,
	ticks: {},
	input: obj({}),
});

export const AntigravityProvider = ProviderV1.evolve(
	(e) =>
		e
			.addState("dashboard", Dashboard)
			.addMethod("savePolicy", Stored, nul())
			.addMethod("probe", obj({}), nul())
			.addTick("preferences", {
				label: messages.message("preferences"),
				gives: ["dashboard", "savePolicy", "probe"],
			}),
	{ for: { preferences: "people" }, atLeast: { preferences: viewer } },
);
export type ProviderThing = IdOf<typeof AntigravityProvider>;
