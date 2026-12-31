// The model provider on the server: its one thing in Pi, and the models `agy acp` offers the account, read when the
// plugin starts and at each Refresh. `agy` owns the sign-in: `authorize` hands out a placeholder.

import {
	arr,
	bool,
	type Ctx,
	callerKeyOf,
	constant,
	contribute,
	type defineFacet,
	epochNow,
	type FacetHost,
	forbidden,
	int,
	invalid,
	type JsonValue,
	method,
	obj,
	type PiRoamPrincipal,
	PluginError,
	type Problem,
	str,
	unknown,
	until,
} from "@earendil-works/pi-roam/v1";
import {
	DEFAULT_PROMPT_CACHE,
	ModelCatalog,
	ModelId,
	ModelsRefreshedAt,
	PromptCache,
} from "@earendil-works/pi-roam/v1/providers";
import { makeThing, OwnerAccess, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	ModelDefinitions,
	ModelRows,
	modelDefinition,
	modelInfo,
	modelRows,
	setPromptCache,
} from "@earendil-works/pi-roam/v1/server/providers";
import { AcpError, AUTH_REQUIRED } from "./agy/acp.ts";
import { importPolicy } from "./agy/config.ts";
import { forPi, modelOf, type OfferedModel, offeredModels } from "./agy/model.ts";
import { proxyPort } from "./agy/proxy.ts";
import { ANTIGRAVITY_PROVIDER, AntigravityProvider, type ProviderThing } from "./contract.ts";
import { messages } from "./messages.ts";
import { antigravityPlugin } from "./plugin.ts";
import { Dashboard, DEFAULTS, migrateSettings, SNAPSHOT_ENV, Stored, snapshot, validPolicy } from "./policy.ts";

const NAME = "Antigravity";

// Runtime data is ephemeral. The catalog stores native windows, never derived limits.
type Read = {
	models: OfferedModel[];
	refreshedAt: ModelsRefreshedAt;
	checkedAt: number;
	agentVersion: string;
	health: Dashboard["health"];
	port: number;
};

const Settings = antigravityPlugin.thingValue(AntigravityProvider, "policy", {
	version: 2,
	migrate: migrateSettings,
	schema: Stored,
	empty: { revision: 0, policy: DEFAULTS },
});

function network(settings: Stored) {
	const value = process.env.PI_ANTIGRAVITY_PROXY;
	if (value === undefined)
		return { networkManaged: false, networkInvalid: false, effectivePort: settings.policy.proxyPort };
	try {
		return { networkManaged: true, networkInvalid: false, effectivePort: proxyPort(value) };
	} catch {
		return { networkManaged: true, networkInvalid: true, effectivePort: 0 };
	}
}

function portOf(settings: Stored): number {
	const net = network(settings);
	if (!settings.revision || net.networkInvalid) throw refusal("invalidPolicy", "");
	return net.effectivePort;
}

export const AntigravityCatalog = antigravityPlugin.local("catalog", {
	version: 3,
	params: { thing: str<ProviderThing>() },
	members: {
		models: arr(obj({ id: str(), name: str(), contextWindow: int(), levels: arr(str()) })),
		rows: ModelRows,
		catalog: ModelCatalog,
		refreshedAt: ModelsRefreshedAt,
		dashboard: Dashboard,
		definition: method(obj({ model: ModelId }), unknown()),
		refresh: method(obj({ automatic: bool() })),
	},
});

/** Warming would send turns of its own against the plan's quota: off. */
const Cache = antigravityPlugin.thingValue(AntigravityProvider, "prompt-cache", {
	version: 1,
	schema: PromptCache,
	empty: { ...DEFAULT_PROMPT_CACHE, warm: false },
});

function refusal(key: "notListed" | "signInAgain" | "invalidPolicy" | "conflict", details: string): PluginError {
	const problem: Problem = { message: messages.message(key), details };
	return new PluginError(antigravityPlugin.id("problem"), `antigravity: ${key} ${details}`.trim(), problem);
}

export function serveProvider(
	host: FacetHost<PiRoamPrincipal>,
	facet: Parameters<Parameters<typeof defineFacet>[0]>[1],
): void {
	host.serve(AntigravityCatalog, ({ thing }, self) => {
		const kept = Settings.at(self, thing);
		const read = self.writable<Read>({
			models: [],
			checkedAt: 0,
			agentVersion: "",
			refreshedAt: { kind: "none" },
			health: "loading",
			port: -1,
		});
		const effective = self.derive([read, kept.value], ([raw, { policy }]) => raw.models.map((m) => forPi(m, policy)));
		const dashboard = self.derive([read, kept.value, effective], ([raw, settings, models]): Dashboard => {
			const net = network(settings);
			const health = net.networkInvalid
				? "network"
				: raw.health === "migration" && settings.revision > 0
					? "changed"
					: raw.health === "ready" && raw.port !== net.effectivePort
						? "changed"
						: raw.health;
			return {
				settings,
				owner: false,
				...net,
				health,
				checkedAt: raw.checkedAt,
				agentVersion: raw.agentVersion,
				models: models.map((m, i) => ({
					id: m.id,
					name: m.name,
					native: raw.models[i]!.contextWindow,
					effective: m.contextWindow,
				})),
			};
		});
		let inflight: Promise<void> | undefined;
		let lastAuto = 0;
		const refresh = async (signal: AbortSignal | undefined) => {
			const port = portOf(kept.value.value);
			try {
				const { models, version } = await offeredModels(port, signal);
				signal?.throwIfAborted();
				const at = epochNow();
				read.set({
					models,
					agentVersion: version,
					checkedAt: at,
					refreshedAt: { kind: "refreshed", at },
					health: "ready",
					port,
				});
			} catch (error) {
				signal?.throwIfAborted();
				read.set({
					...read.value,
					health: error instanceof AcpError && error.code === AUTH_REQUIRED ? "login" : "failed",
					checkedAt: epochNow(),
				});
			}
		};
		const probe = (signal: AbortSignal | undefined) => {
			inflight ??= refresh(signal).finally(() => {
				inflight = undefined;
			});
			return inflight;
		};
		self.onLive(async (ctx) => {
			if (kept.value.value.revision === 0) {
				try {
					const policy = importPolicy();
					await kept.update((now) => (now.revision ? now : { revision: 1, policy }), ctx);
					await until(kept.value, (v) => v.revision > 0, ctx);
				} catch {
					if (!ctx.abortSignal?.aborted) read.set({ ...read.value, health: "migration" });
					return;
				}
			}
			await probe(ctx.abortSignal).catch(() => {});
		});
		return {
			models: effective,
			dashboard,
			rows: modelRows(
				self,
				self.derive([effective], ([models]) => models.map((m) => modelInfo(modelOf(m)))),
			),
			catalog: self.derive(
				[dashboard],
				([{ health }]): ModelCatalog =>
					health === "ready" || health === "loading" || health === "changed"
						? { kind: "listed" }
						: {
								kind: "failed",
								message: messages.message(
									health === "migration" || health === "network" ? "invalidPolicy" : "notListed",
								),
								details: health === "login" ? "Run agy login and refresh." : "",
							},
			),
			refreshedAt: self.derive([read], ([raw]) => raw.refreshedAt),
			definition: async ({ model }) => {
				const found = effective.value.find((m) => m.id === model);
				return found === undefined ? null : modelDefinition(modelOf(found));
			},
			refresh: async ({ automatic }, ctx) => {
				if (automatic && !inflight && Date.now() - lastAuto < 15000)
					throw refusal("notListed", "Refresh models after agy login.");
				if (automatic) lastAuto = Date.now();
				await probe(ctx.abortSignal);
				if (read.value.health !== "ready")
					throw refusal("notListed", read.value.health === "login" ? "Run agy login and refresh." : "");
				return null;
			},
		};
	});
	thingServer(host, AntigravityProvider, {
		policy: { restrict: {} },
		values: [Cache, Settings],
		implement: ({ thing, self, caller }) => {
			const offered = self.get(AntigravityCatalog, { thing });
			const cache = Cache.at(self, thing);
			const kept = Settings.at(self, thing);
			const owner =
				caller.kind === "person"
					? self.get(OwnerAccess, { callerKey: callerKeyOf(caller) }).owner
					: constant(false);
			const requireOwner = async (ctx: Ctx<PiRoamPrincipal>) => {
				if (
					caller.kind !== "person" ||
					!(await ctx.get(OwnerAccess, { callerKey: callerKeyOf(caller) })).owner.value
				)
					throw forbidden("Antigravity: only a Pi owner can change settings.", {
						message: messages.message("ownerRequired"),
					});
			};
			return {
				dashboard: () =>
					self.derive([offered.dashboard, owner], ([view, allowed]) => ({ ...view, owner: allowed })),
				savePolicy: async ({ revision, policy }, ctx) => {
					await requireOwner(ctx);
					if (!validPolicy(policy))
						throw invalid("args", "Invalid provider settings", { message: messages.message("invalidPolicy") });
					const net = network(kept.value.value);
					if (net.networkManaged && policy.proxyPort !== kept.value.value.policy.proxyPort)
						throw refusal("invalidPolicy", "");
					await kept.update((now) => {
						if (now.revision !== revision) throw refusal("conflict", "");
						return { revision: revision + 1, policy };
					}, ctx);
					return null;
				},
				probe: async (_args, ctx) => {
					await requireOwner(ctx);
					return offered.refresh({ automatic: false }, ctx);
				},
				info: self.derive([offered.models, offered.catalog], ([models, catalog]) => ({
					providerType: ANTIGRAVITY_PROVIDER,
					providerName: NAME,
					method: "oauth" as const,
					status: models.length > 0 ? ("signedIn" as const) : ("signInAgain" as const),
					catalog,
				})),
				models: self.list("models", offered.rows).value,
				authorize: async (_args, ctx) => {
					// Signed in since the last look, maybe: this look refuses with why not.
					if (offered.models.value.length === 0) await offered.refresh({ automatic: true }, ctx);
					const settings = kept.value.value;
					return {
						auth: { apiKey: "external-process" },
						env: { [SNAPSHOT_ENV]: JSON.stringify(snapshot(settings, portOf(settings))) },
						source: "Antigravity CLI",
					};
				},
				signInAgain: async () => {
					throw refusal("signInAgain", "");
				},
				modelsRefreshedAt: self.derive([offered.refreshedAt], ([at]) => at),
				refreshModels: (_args, ctx) => offered.refresh({ automatic: false }, ctx),
				promptCache: cache.value,
				setPromptCache: (change, ctx) => setPromptCache(cache, change, ctx),
			};
		},
	});
	facet.contribute(ModelDefinitions, [
		{
			kind: AntigravityProvider.name,
			definition: async (provider, model, ctx) => {
				const found = await (
					await ctx.get(AntigravityCatalog, { thing: provider as string as ProviderThing })
				).definition({ model }, ctx);
				return (found ?? undefined) as JsonValue | undefined;
			},
		},
	]);
	// The one thing, in Pi, by its key: a delete and a start make the same again.
	contribute(host, antigravityPlugin.id("ensure-provider"), (self) => {
		self.onLive(async (ctx) => {
			const things = await ctx.get(Things, {});
			const by = { kind: "plugin" as const, plugin: antigravityPlugin.name };
			const made = { workspace: await things.pi({}, ctx), name: NAME, input: {}, by, key: "antigravity" };
			await makeThing(things, AntigravityProvider, made, ctx);
		});
	});
}
