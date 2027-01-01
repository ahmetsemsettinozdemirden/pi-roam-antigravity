// The bridge with Pi's tools over HTTP: a call that takes long is waited for again, and nobody without the token gets in.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { asList, asText, type Json } from "../agy/acp.ts";
import { type BridgeCall, ToolBridge, WAIT_TOOL } from "../agy/bridge.ts";

import { HISTORY, History } from "../agy/history.ts";

let bridge: ToolBridge;
let calls: BridgeCall[];
let server: Json;
beforeEach(async () => {
	calls = [];
	bridge = new ToolBridge((call) => calls.push(call), 50);
	bridge.tools = [{ name: "bash", description: "", parameters: {} }];
	server = await bridge.start();
});
afterEach(() => bridge.close());

const post = (headers: Record<string, string>, name: string, args: Json) =>
	fetch(asText(server.url), {
		method: "POST",
		headers,
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
	});
async function call(name: string, args: Json): Promise<string> {
	const headers = Object.fromEntries(asList(server.headers).map((one) => [asText(one.name), asText(one.value)]));
	const answer = (await (await post(headers, name, args)).json()) as { result: { content: { text: string }[] } };
	return answer.result.content[0]!.text;
}

it("answers that a long call still runs, and gives its result to a later wait", async () => {
	assert.match(await call("bash", {}), /Still running/);
	const { id } = calls[0]!;
	assert.match(await call(WAIT_TOOL, { id }), /Still running/);
	bridge.settle(id, { content: [{ type: "text", text: "done" }], isError: false });
	assert.equal(await call(WAIT_TOOL, { id }), "done");
	assert.match(await call(WAIT_TOOL, { id }), /No call/);
	assert.equal(calls.length, 1);
});

it("listens no more when it was closed while it started", async () => {
	const early = new ToolBridge(() => {});
	const starting = early.start();
	early.close();
	const { url } = await starting.catch(() => ({ url: undefined }));
	if (url !== undefined) await assert.rejects(fetch(asText(url), { method: "POST" }));
});

it("refuses a caller without the token, and a tool Pi doesn't offer", async () => {
	assert.equal((await post({ authorization: "Bearer guess" }, "bash", {})).status, 401);
	assert.match(await call("rm", {}), /offers no tool/);
	assert.equal(calls.length, 0);
});

it("keeps paged history private to a single open bridge, with exact Unicode, bounds and search", async () => {
	const name = HISTORY.name;
	assert.match(await call(name, {}), /offers no tool/);
	const original = `${"a".repeat(3999)}🧵 İğne 東京${"z".repeat(3000)}`;
	bridge.archive = new History([{ type: "text", text: original }]);
	assert.equal((await post({}, name, {})).status, 401);
	const page1 = await call(name, {});
	assert.match(page1, /Range 0–3999/);
	const page2 = await call(name, { offset: 3999 });
	assert.equal(page1.split("\n")[1]! + page2.split("\n")[1]!, original);
	assert.match(await call(name, { query: "İğne" }), /🧵 İğne 東京/);
	assert.match(await call(name, { query: "a", offset: 4000 }), /No matching/);
	for (const offset of [-1, 0.5, 9999999, "0"]) assert.match(await call(name, { offset }), /Invalid/);
	assert.match(await call(name, { image: 1 }), /No such/);
	assert.equal(calls.length, 0);
	bridge.close();
	assert.equal(bridge.archive, undefined);
});
