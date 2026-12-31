// Antigravity as a model provider against the scripted `agy acp`: Pi's tools run in the middle of its turn, its own
// are refused, and each request sends only what its session hasn't seen.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type AssistantMessage,
	cleanupSessionResources,
	type Message,
	normalizeContext,
	type SimpleStreamOptions,
} from "@earendil-works/pi-roam/v1/worker";
import { modelOf, offeredModels } from "../agy/model.ts";
import { streamAntigravity } from "../agy/provider.ts";

import { DEFAULTS, SNAPSHOT_ENV, snapshot } from "../policy.ts";

const env = { [SNAPSHOT_ENV]: JSON.stringify(snapshot({ revision: 1, policy: DEFAULTS }, 8765)) };
const model = modelOf({ id: "neon", name: "Neon", contextWindow: 1_000_000, levels: ["low", "high"] });
const tools = [
	{ name: "bash", description: "Runs a command", parameters: { type: "object", properties: {} } as never },
];

let folder: string;
beforeEach(() => {
	folder = mkdtempSync(join(tmpdir(), "antigravity-provider-test-"));
	process.env.PI_ANTIGRAVITY_COMMAND = fileURLToPath(new URL("fake-agy.mjs", import.meta.url));
	process.env.FAKE_AGY_LOG = join(folder, "log");
	process.env.PI_ANTIGRAVITY_CONFIG = join(folder, "provider.json");
});
afterEach(() => {
	cleanupSessionResources("c1");
	for (const name of [
		"PI_ANTIGRAVITY_COMMAND",
		"FAKE_AGY_LOG",
		"FAKE_AGY_SIGNED_OUT",
		"PI_ANTIGRAVITY_CONFIG",
		"FAKE_AGY_OLD",
		"FAKE_AGY_FALLBACK",
	])
		delete process.env[name];
	rmSync(folder, { recursive: true, force: true });
});

const user = (content: string): Message => ({ role: "user", content, timestamp: 0 });
const result = (toolCallId: string, text: string): Message => ({
	role: "toolResult",
	toolCallId,
	toolName: "bash",
	content: [{ type: "text", text }],
	isError: false,
	timestamp: 0,
});
const ask = (messages: Message[], options: SimpleStreamOptions = {}): Promise<AssistantMessage> =>
	streamAntigravity(model, normalizeContext({ systemPrompt: "Be Pi.", messages, tools }), {
		sessionId: "c1",
		env,
		...options,
	}).result();
const textOf = ({ content }: AssistantMessage) =>
	content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
const callsOf = ({ content }: AssistantMessage) =>
	content.flatMap((block) => (block.type === "toolCall" ? [block] : []));
/** What the fake `agy` was sent. */
const sent = (method: string) =>
	readFileSync(join(folder, "log"), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line))
		.filter((message) => message.method === method);

it("uses a private managed agent and preserves it across a tool change until cleanup", async () => {
	const first = await ask([user("echo one")]);
	assert.equal(first.stopReason, "stop", first.errorMessage);
	const { cwd, _meta } = sent("session/new")[0].params;
	assert.doesNotMatch(_meta.antigravity.systemPrompt.append, /web search works/);
	const agent = join(cwd, ".agents", "agents", "pi-managed.md");
	const definition = readFileSync(agent, "utf8");
	assert.match(definition, /inheritCustomizations: false/);
	assert.match(definition, /excludeDefaultComponents: true/);
	assert.match(definition, /tools: \[\]/);
	assert.doesNotMatch(definition, /Be Pi/);
	writeFileSync(join(folder, "provider.json"), '{"sandbox":false}');
	const second = await streamAntigravity(
		model,
		normalizeContext({ systemPrompt: "Be Pi.", messages: [user("echo one"), first, user("echo two")], tools: [] }),
		{
			sessionId: "c1",
			env: {
				[SNAPSHOT_ENV]: JSON.stringify(
					snapshot({ revision: 2, policy: { ...DEFAULTS, sandbox: false, nativeTools: ["search_web"] } }, 9999),
				),
			},
		},
	).result();
	assert.equal(second.stopReason, "stop", second.errorMessage);
	assert.equal(sent("session/resume")[0].params.cwd, cwd);
	assert.equal(readFileSync(agent, "utf8"), definition);
	assert.deepEqual(
		sent("initialize").map((m) => m.port),
		["8765", "8765"],
	);
	const flags = ["acp", "--agent=pi-managed", "--sandbox", "--disable-telemetry"];
	assert.deepEqual(
		sent("initialize").map((m) => m.argv),
		[flags, flags],
	);
	cleanupSessionResources("c1");
	assert.equal(existsSync(cwd), false);
});

it("fails closed without a valid authorize snapshot", async () => {
	for (const value of [
		undefined,
		"{}",
		"bad",
		...[
			{ version: 1 },
			{ version: 3 },
			{ nativeTools: undefined },
			{ nativeTools: ["search_web", "search_web"] },
			{ nativeTools: ["*"] },
			{ nativeTools: ["mcp_pi_bash"] },
			{ nativeTools: ["search_web\ntools: [run_command]"] },
			{ proxyPort: 65536 },
			{ idleMinutes: 0 },
			{ waitSeconds: 151 },
			{ revision: 0 },
		].map((change) => JSON.stringify({ ...JSON.parse(env[SNAPSHOT_ENV]), ...change })),
	]) {
		const answer = await ask([user("echo hi")], { env: value === undefined ? {} : { [SNAPSHOT_ENV]: value } });
		assert.equal(answer.stopReason, "error");
		assert.match(answer.errorMessage ?? "", /snapshot/);
	}
	assert.equal(existsSync(join(folder, "log")), false);
});

for (const key of ["FAKE_AGY_OLD", "FAKE_AGY_FALLBACK"]) {
	it(`does not prompt or retry with a different profile on ${key}`, async () => {
		process.env[key] = "1";
		const answer = await ask([user("echo hi")]);
		assert.equal(answer.stopReason, "error");
		assert.match(answer.errorMessage ?? "", /Pi-managed/);
		assert.equal(sent("session/prompt").length, 0);
		assert.equal(sent("initialize").length, 1);
	});
}

it("reports an executor error even on end_turn, but preserves a model quoting the same text", async () => {
	const failed = await ask([user("executor error")]);
	assert.equal(failed.stopReason, "error");
	assert.match(textOf(failed), /failed to construct/);
	const quoted = await ask([user("quote diagnostic")]);
	assert.equal(quoted.stopReason, "stop");
	assert.equal(sent("session/new").length, 2);
});

it("runs Pi's tools in the middle of one turn, both calls at once, and takes a message sent meanwhile", async () => {
	const first = await ask([user("two tools")]);
	assert.equal(first.stopReason, "toolUse");
	assert.equal(textOf(first), "Looking.");
	const calls = callsOf(first);
	assert.deepEqual(calls.map((call) => call.arguments).toSorted(), [{ command: "ls" }, { command: "pwd" }]);
	assert.equal(first.usage.totalTokens, 110);

	const results = calls.map((call, index) => result(call.id, `out${index}`));
	const second = await ask([user("two tools"), first, ...results, user("hurry")]);
	assert.equal(second.stopReason, "stop", second.errorMessage);
	assert.match(textOf(second), /out0/);
	assert.match(textOf(second), /out1/);
	assert.match(textOf(second), /hurry/);
	assert.equal(second.usage.totalTokens, 125);
	assert.equal(sent("session/prompt").length, 1);
});

it("sends only what is new, and tells the conversation again when Pi changed it", async () => {
	const first = await ask([user("echo one")]);
	const second = await ask([user("echo one"), first, user("echo two")]);
	assert.equal(textOf(second), '["echo two"]');
	assert.equal(sent("session/new").length, 1);
	// Compacted: the previous answers are gone. Retelling in the old session would leave its old memory intact.
	const third = await ask([user("Summary: we said one and two."), user("echo three")], {
		env: { [SNAPSHOT_ENV]: JSON.stringify(snapshot({ revision: 2, policy: DEFAULTS }, 9234)) },
	});
	assert.deepEqual(
		sent("initialize").map((m) => m.port),
		["8765", "9234"],
	);
	assert.match(textOf(third), /Summary/);
	assert.equal(sent("session/new").length, 2);
	assert.equal(sent("session/resume").length, 0);
	const elsewhere = { ...first, responseId: "other", provider: "x", model: "y" } as AssistantMessage;
	const fourth = await ask([user("echo a"), elsewhere, user("echo b")]);
	assert.match(textOf(fourth), /<conversation>.*echo a.*Assistant.*echo b/s);
});

it("keeps the session for an incremental Code Mode namespace update", async () => {
	const first = await ask([user("echo one")]);
	const delta: Message = {
		role: "system",
		content: "",
		timestamp: 1,
		sections: { codemode: "local__daemons__daemon" },
	};
	const second = await ask([user("echo one"), first, delta, user("echo tools")]);
	assert.equal(second.stopReason, "stop", second.errorMessage);
	assert.match(textOf(second), /pi_instructions_update.*local__daemons__daemon/);
	assert.equal(sent("session/new").length, 1);
});

for (const [reason, expected] of [
	["cancelled", "aborted"],
	["refusal", "error"],
	["max_turn_requests", "error"],
	["unrecognized", "error"],
	["", "error"],
	["end_turn", "stop"],
	["max_tokens", "length"],
] as const) {
	it(`maps ${reason || "a missing stop reason"} to ${expected} and keeps streamed text`, async () => {
		const input = user(`finish:${reason}`);
		const answer = await ask([input]);
		assert.equal(answer.stopReason, expected, answer.errorMessage);
		assert.equal(textOf(answer), "partial");
		if (expected === "aborted" || expected === "error") {
			assert.ok(answer.errorMessage?.includes(reason || "missing stop reason"));
			const next = await ask([input, answer, user("echo retry")]);
			assert.equal(next.stopReason, "stop", next.errorMessage);
			assert.equal(sent("session/new").length, 2);
		}
	});
}

it("refuses Antigravity's own tools and sends it on", async () => {
	const answer = await ask([user("own tool")]);
	assert.equal(textOf(answer), "nudged");
	assert.equal(answer.stopReason, "stop");
});

it("stops at once, and the next request starts afresh", async () => {
	const stop = new AbortController();
	const hanging = ask([user("hang")], { signal: stop.signal });
	setTimeout(() => stop.abort(), 300);
	assert.equal((await hanging).stopReason, "aborted");
	assert.match(textOf(await ask([user("hang"), user("echo again")])), /echo again/);
	assert.equal(sent("session/new").length, 2);
});

it("goes on in a new session when the one with the open calls is gone", async () => {
	const first = await ask([user("two tools")]);
	cleanupSessionResources("c1");
	const calls = callsOf(first);
	const answer = await ask([user("two tools"), first, ...calls.map(({ id }) => result(id, "late")), user("echo on")]);
	assert.match(textOf(answer), /Result of bash.*late.*echo on/s);
});

it("answers with an error when its session can't even be made", { timeout: 10_000 }, async () => {
	const before = process.env.TMPDIR;
	process.env.TMPDIR = join(folder, "gone");
	try {
		const answer = await ask([user("echo hi")]);
		assert.equal(answer.stopReason, "error");
		assert.match(answer.errorMessage ?? "", /ENOENT/);
	} finally {
		if (before === undefined) delete process.env.TMPDIR;
		else process.env.TMPDIR = before;
	}
});

it("gives Pi's instructions to the session, and says when nobody is signed in", async () => {
	await ask([user("echo hi")]);
	assert.match(sent("session/new")[0].params._meta.antigravity.systemPrompt.append, /Be Pi\./);
	cleanupSessionResources("c1");
	process.env.FAKE_AGY_SIGNED_OUT = "1";
	const answer = await ask([user("echo hi")]);
	assert.equal(answer.stopReason, "error");
	assert.match(answer.errorMessage ?? "", /agy login/);
});

it("lists the models agy offers, each with its window, and no thinking when it has none", async () => {
	const { models: offered } = await offeredModels(0);
	assert.deepEqual(sent("initialize")[0].argv, ["acp"]);
	assert.deepEqual(offered, [
		{ id: "neon", name: "Neon", contextWindow: 1_000_000, levels: [] },
		{ id: "carbon", name: "Carbon", contextWindow: 500_000, levels: [] },
	]);
	assert.equal(modelOf(offered[0]!).name, "Neon");
	assert.equal(modelOf(offered[0]!).reasoning, false);
});

it("exposes exactly the selected native tools, not approvals; a new session resets to its own list", async () => {
	const enabled = {
		[SNAPSHOT_ENV]: JSON.stringify(
			snapshot({ revision: 2, policy: { ...DEFAULTS, nativeTools: ["search_web", "write_file"] } }, 0),
		),
	};
	const answer = await ask([user("own tool")], { env: enabled });
	assert.equal(textOf(answer), "nudged");
	const definition = (i: number) =>
		readFileSync(join(sent("session/new")[i].params.cwd, ".agents/agents/pi-managed.md"), "utf8");
	assert.match(definition(0), /^tools: \["search_web","write_file"\]$/m);
	assert.match(definition(0), /^commandExecutionPolicy: off$/m);
	assert.doesNotMatch(definition(0), /Use only the session's Pi MCP tools/);
	cleanupSessionResources("c1");
	const fresh = await ask([user("echo ok")]);
	assert.equal(fresh.stopReason, "stop");
	assert.match(definition(1), /^tools: \[\]$/m);
});
