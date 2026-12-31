import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	defineFacet,
	type FacetHost,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { thingIdFor, thingServer } from "@earendil-works/pi-roam/v1/server";
import { ids, type KindServer, kindServer, owner, within } from "@earendil-works/pi-roam/v1/testing";
import { AntigravityProvider } from "../contract.ts";
import { antigravityPlugin } from "../plugin.ts";
import { DEFAULTS, received, SNAPSHOT_ENV, type Stored, StoredV1 } from "../policy.ts";
import antigravityServer from "../server.ts";

let folder: string;
let k: KindServer<typeof AntigravityProvider>;
const id = () => thingIdFor(k.pi, AntigravityProvider, "antigravity");
const original = process.env.PI_ANTIGRAVITY_PROXY;
beforeEach(() => {
	folder = mkdtempSync(join(tmpdir(), "agy-server-test-"));
	process.env.FAKE_AGY_LOG = join(folder, "log");
	process.env.PI_ANTIGRAVITY_CONFIG = join(folder, "config.json");
	process.env.PI_ANTIGRAVITY_PROXY_FILE = join(folder, "proxy");
	process.env.PI_ANTIGRAVITY_COMMAND = fileURLToPath(new URL("fake-agy.mjs", import.meta.url));
	delete process.env.PI_ANTIGRAVITY_PROXY;
});
async function start(server = antigravityServer) {
	k = await kindServer(
		{ name: antigravityPlugin.name, root: fileURLToPath(new URL("../", import.meta.url)), server },
		AntigravityProvider,
		context,
	);
}
afterEach(async () => {
	await k?.close();
	for (const key of [
		"PI_ANTIGRAVITY_COMMAND",
		"PI_ANTIGRAVITY_CONFIG",
		"PI_ANTIGRAVITY_PROXY_FILE",
		"FAKE_AGY_SIGNED_OUT",
		"FAKE_AGY_LOG",
		"PI_ANTIGRAVITY_PROXY",
	])
		delete process.env[key];
	if (original !== undefined) process.env.PI_ANTIGRAVITY_PROXY = original;
	rmSync(folder, { recursive: true, force: true });
});

it("imports both files once, guards writes by owner and revision, re-derives both windows and keeps stale rows", async () => {
	writeFileSync(
		join(folder, "config.json"),
		JSON.stringify({ maxContextWindow: 262144, modelOverrides: { neon: { maxContextWindow: 393216 } } }),
	);
	writeFileSync(join(folder, "proxy"), "http://localhost:7788");
	await start();
	const person = await owner(k, context);
	await k.holding(person, k.pi, id(), async (ref, ctx) => {
		const first = await until(ref.dashboard!, (v) => v.health === "ready", within("first catalog", ctx));
		assert.equal(first.owner, true);
		assert.equal(first.settings.revision, 1);
		assert.equal(first.effectivePort, 7788);
		assert.deepEqual(first.settings.policy.nativeTools, []);
		assert.deepEqual(
			first.models.map((m) => m.effective),
			[393216, 262144],
		);
		assert.deepEqual(
			first.models.map((m) => m.native),
			[1000000, 500000],
		);
		await assert.rejects(
			ref.savePolicy!({ revision: 1, policy: { ...DEFAULTS, nativeTools: ["search_web", "search_web"] } }, ctx),
		);
		const edited: Stored = {
			revision: 1,
			policy: { ...DEFAULTS, nativeTools: ["search_web", "read_file"], proxyPort: 8811, maxContextWindow: 131072 },
		};
		await ref.savePolicy!(edited, ctx);
		await assert.rejects(ref.savePolicy!(edited, ctx));
		await until(
			ref.models,
			({ rows }) => rows.length === 2 && rows.every((m) => m.contextWindow === 131072),
			within("immediate picker update", ctx),
		);
		process.env.FAKE_AGY_SIGNED_OUT = "1";
		await assert.rejects(ref.probe!({}, ctx));
		const stale = await until(ref.dashboard!, (v) => v.health === "login", within("stale", ctx));
		assert.equal(stale.models.length, 2);
		delete process.env.FAKE_AGY_SIGNED_OUT;
	});
	const other = await k.person("Non-owner");
	await k.role(k.pi, id(), { kind: "person", person: other.person }, "admin");
	await k.holding(other, k.pi, id(), async (ref, ctx) => {
		await assert.rejects(ref.savePolicy!({ revision: 2, policy: DEFAULTS }, ctx));
		await assert.rejects(ref.probe!({}, ctx));
		assert.equal(typeof ref.refreshModels, "function");
	});
	writeFileSync(join(folder, "config.json"), "invalid now");
	await k.reload();
	const session = ids.session("s1");
	await k.holding({ kind: "worker", session }, await k.workspace(session), id(), async (ref, ctx) => {
		assert.equal(ref.savePolicy, undefined);
		assert.equal(ref.refreshModels, undefined);
		assert.equal(ref.probe, undefined);
		await until(ref.info, (v) => v.status === "signedIn", within("catalog after reload", ctx));
		const auth = await ref.authorize!({}, ctx);
		const value = received(auth.env?.[SNAPSHOT_ENV]);
		assert.equal(value.revision, 2);
		assert.equal(value.proxyPort, 8811);
		assert.deepEqual(value.nativeTools, ["search_web", "read_file"]);
	});
});

it("never falls back to direct on bad migration and permits explicit recovery", async () => {
	writeFileSync(join(folder, "proxy"), "http://bad.example:9000");
	await start();
	await k.holding(await owner(k, context), k.pi, id(), async (ref, ctx) => {
		const first = await until(ref.dashboard!, (v) => v.health === "migration", within("migration", ctx));
		assert.equal(first.settings.revision, 0);
		await assert.rejects(ref.probe!({}, ctx));
		await ref.savePolicy!({ revision: 0, policy: DEFAULTS }, ctx);
		await until(ref.dashboard!, (v) => v.settings.revision === 1, within("manual recovery", ctx));
		await ref.probe!({}, ctx);
		await until(ref.dashboard!, (v) => v.health === "ready", within("recovered", ctx));
	});
});
it("accepts one of two competing saves, avoids discovery on budget changes and coalesces probes", async () => {
	await start();
	const count = () =>
		readFileSync(join(folder, "log"), "utf8")
			.split("\n")
			.filter((line) => line.includes('"method":"initialize"')).length;
	await k.holding(await owner(k, context), k.pi, id(), async (ref, ctx) => {
		const initial = await until(ref.dashboard!, (v) => v.health === "ready", within("catalog", ctx));
		const before = count();
		const results = await Promise.allSettled(
			[98304, 196608].map((maxContextWindow) =>
				ref.savePolicy!({ revision: initial.settings.revision, policy: { ...DEFAULTS, maxContextWindow } }, ctx),
			),
		);
		assert.deepEqual(results.map((r) => r.status).sort(), ["fulfilled", "rejected"]);
		const saved = await until(ref.dashboard!, (v) => v.settings.revision === 2, within("saved", ctx));
		assert.equal(saved.models[0]?.effective, saved.settings.policy.maxContextWindow);
		assert.equal(count(), before);
		await Promise.all([ref.probe!({}, ctx), ref.probe!({}, ctx)]);
		assert.equal(count(), before + 1);
	});
});
it("deployment proxy wins, remains visible and cannot be edited", async () => {
	process.env.PI_ANTIGRAVITY_PROXY = "http://127.0.0.1:8881";
	await start();
	await k.holding(await owner(k, context), k.pi, id(), async (ref, ctx) => {
		const result = await until(ref.dashboard!, (v) => v.health === "ready", within("catalog", ctx));
		assert.equal(result.effectivePort, 8881);
		assert.equal(result.networkManaged, true);
		await assert.rejects(ref.savePolicy!({ revision: 1, policy: { ...DEFAULTS, proxyPort: 1234 } }, ctx));
	});
});

it("opens 0.6 settings from Chord without granting any native tools or reimporting files", async () => {
	const policy = {
		sandbox: true,
		disableTelemetry: true,
		proxyPort: 0,
		idleMinutes: 5,
		waitSeconds: 150,
		maxContextWindow: null,
		overrides: [],
	};
	const saved = {
		revision: 9,
		policy: {
			...policy,
			idleMinutes: 7,
			proxyPort: 8754,
			maxContextWindow: 131072,
			overrides: [{ id: "absent", window: 200000 }],
		},
	};
	const old = antigravityPlugin.thingValue(AntigravityProvider, "policy", {
		version: 1,
		schema: StoredV1,
		empty: { revision: 0, policy },
	});
	await start(
		defineFacet((host: FacetHost<PiRoamPrincipal>) => {
			thingServer(host, AntigravityProvider, {
				policy: { restrict: {} },
				values: [old],
				making: async (made, ctx) => void (await old.start(made.thing, saved, ctx)),
				implement: () => {
					throw new Error("Seed only");
				},
			});
		}),
	);
	const previous = await k.thingIn(k.pi, "Existing provider", {});
	writeFileSync(join(folder, "config.json"), "invalid");
	await k.world.reload(antigravityPlugin.name, context, antigravityServer);
	await k.holding(await owner(k, context), k.pi, previous, async (ref, ctx) => {
		const view = await until(ref.dashboard!, (v) => v.health === "ready", within("migrated catalog", ctx));
		assert.deepEqual(view.settings, { revision: 9, policy: { ...saved.policy, nativeTools: [] } });
	});
});
