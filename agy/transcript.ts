// Pi owns the history. Preserve the same ordered text and images in ACP prompts and MCP replies.
import { createHash } from "node:crypto";
import {
	type AssistantMessage,
	contentText,
	getInitialSystemMessage,
	type Message,
	renderSystemMessageUpdate,
	type ToolResultMessage,
	type TranscriptContext,
} from "@earendil-works/pi-roam/v1/worker";
import { type BridgeResult, SERVER } from "./bridge.ts";

type Messages = TranscriptContext["messages"];
type Block = BridgeResult["content"][number];
const text = (value: string): Block => ({ type: "text", text: value });

/** What Antigravity is told besides its own prompt: where it works, then Pi's whole system prompt. */
export function instructions(system: string): string {
	return [
		`Pi Roam manages your workspace and tools. Pi's tool names below refer to the "${SERVER}" MCP server (mcp_${SERVER}_...).`,
		`<pi_instructions>\n${system}\n</pi_instructions>`,
	].join("\n\n");
}

/** Only model-visible content: no private reasoning, signatures or tool diagnostics. */
function content(message: Message): Block[] {
	if (message.role === "system") {
		const delta = renderSystemMessageUpdate(message);
		return delta ? [text(`<pi_instructions_update>\n${delta}\n</pi_instructions_update>`)] : [];
	}
	if (typeof message.content === "string") return [text(message.content)];
	return message.content.flatMap((block): Block[] => {
		switch (block.type) {
			case "text":
				return [text(block.text)];
			case "image":
				return [{ type: "image", data: block.data, mimeType: block.mimeType }];
			case "toolCall":
				return [
					text(
						`[Assistant called ${block.name}, id=${block.id}]\n${block.argumentsError ?? JSON.stringify(block.arguments)}`,
					),
				];
			default: // Thinking and opaque provider metadata are not part of replay.
				return [];
		}
	});
}

/** A response ID alone can survive a change to the history before it. Keep a digest, not a second transcript. */
export type Checkpoint = { id: string; size: number; digest: string };
export function transcript(all: Messages, last: Checkpoint | undefined, single: boolean) {
	const messages = getInitialSystemMessage(all) ? all.slice(1) : all;
	const hash = single ? undefined : createHash("sha256");
	function add(m: Message) {
		if (!hash) return;
		const label = m.role === "toolResult" ? [m.role, m.toolCallId, m.toolName, m.isError] : [m.role];
		hash.update(JSON.stringify(label));
		for (const block of content(m)) hash.update(JSON.stringify(block));
	}
	let news: Message[] | undefined;
	for (const [index, m] of messages.entries()) {
		add(m);
		if (
			last &&
			index + 1 === last.size &&
			m.role === "assistant" &&
			m.responseId === last.id &&
			hash?.copy().digest("hex") === last.digest
		)
			news = messages.slice(last.size);
	}
	return {
		messages,
		news,
		remember(answer: AssistantMessage): Checkpoint | undefined {
			if (!hash || !answer.responseId) return undefined;
			add(answer);
			return { id: answer.responseId, size: messages.length + 1, digest: hash.digest("hex") };
		},
	};
}

/** ACP takes prompt blocks, not a role-indexed transcript. Label past turns without flattening media. */
function history(m: Message): Block[] {
	const blocks = content(m);
	if (!blocks.length || m.role === "system") return blocks;
	const label =
		m.role === "toolResult"
			? `Result of ${m.toolName}, id=${m.toolCallId}${m.isError ? ", failed" : ""}`
			: m.role === "user"
				? "User"
				: "Assistant";
	return [text(`[${label}]\n`), ...blocks, text("\n")];
}

/** New and resumed processes get the effective prompt at open. Only a live process needs the deltas. */
export function promptFor(messages: readonly Message[], opened: boolean): Block[] {
	const input = opened ? messages.filter((m) => m.role !== "system") : messages;
	const last = input.findLastIndex((m) => m.role === "assistant" || m.role === "toolResult") + 1;
	const current = input.slice(last).flatMap(content);
	const prompt = last
		? [
				text(
					"Continue this conversation. Calls shown here are history; do not repeat completed work.\n<conversation>\n",
				),
				...input.slice(0, last).flatMap(history),
				text("</conversation>\n"),
			]
		: [];
	return prompt.concat(current.length ? current : [text("Continue from where it stopped.")]);
}

// agy 1.6.7 replaces the middle of long MCP text with a file reference above 10 KiB,
// even across multiple text blocks. Route the complete turn through ACP instead of trimming it.
const MCP_TEXT_BYTES = 10 * 1024;

/** An open turn can only receive MCP replies. If they cannot carry the update, replay Pi's history. */
export function replies(news: readonly Message[], waiting: readonly string[]): Map<string, BridgeResult> | undefined {
	const results = new Map<string, BridgeResult>();
	const notes: Block[] = [];
	for (const m of news) {
		if (m.role === "toolResult") {
			if (notes.length || !waiting.includes(m.toolCallId) || results.has(m.toolCallId)) return undefined;
			results.set(m.toolCallId, resultOf(m));
		} else if (m.role === "assistant") return undefined;
		else notes.push(...history(m));
	}
	const last = waiting.at(-1);
	if (!last || results.size !== waiting.length) return undefined;
	if (notes.length) {
		const reply = results.get(last)!;
		reply.content.push(text("<message_from_the_user_or_pi>\n"), ...notes, text("</message_from_the_user_or_pi>"));
	}
	for (const { content } of results.values()) {
		// The CLI joins text blocks with newlines, separately from image attachments.
		if (Buffer.byteLength(contentText(content)) > MCP_TEXT_BYTES) return undefined;
	}
	return results;
}

function resultOf(message: ToolResultMessage): BridgeResult {
	const blocks = content(message);
	return { content: blocks.length ? blocks : [text("(no output)")], isError: message.isError };
}
