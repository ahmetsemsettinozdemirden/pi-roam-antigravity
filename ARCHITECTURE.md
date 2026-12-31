# Provider architecture

Pi owns the conversation, history, tool permissions and provider settings. Antigravity owns sign-in,
model access and its agent loop. The provider connects the two without maintaining another chat history.

```mermaid
flowchart TB
  UI[Pi Settings] -->|Owner edit + expected revision| Store[Provider settings]
  Store --> Policy[Policy]
  Policy -->|Context limits| Catalog[Effective models]
  Discovery[Model discovery] -->|Native capabilities| Catalog
  Catalog -->|Picker and runtime| Pi[Pi session or subagent]
  Pi --> Worker[Provider session]
  Policy -->|Launch snapshot| Worker
  Worker <-->|Single-use pointer| Cache[Local continuation cache]
  Worker <-->|ACP| Agent[Antigravity CLI]
  Agent -->|Explicit allowlist only| Native[Native CLI tools]
  Agent <-->|Local MCP bridge| Tools[Pi tools and permissions]
  Policy --> Network[Network policy]
  Network --> Discovery
  Network -->|Captured at launch| Agent
```

## State and authority

| Component | Owns | Boundary |
| --- | --- | --- |
| Settings page | Unsaved edits and conflict display | Shows server-reported effective values. Cannot grant permissions. |
| Provider server | Versioned policy on the existing provider Thing in Chord | Checks human Pi ownership and commits only against the expected revision. |
| Policy | Validation, context limits and launch parameters | No file, process or network access. |
| Model catalog | Last successful native capabilities and discovery status | Derives both picker rows and runtime definitions from the same policy. |
| Worker | A logical provider session, its launch snapshot and open tool calls | Uses Pi history, not a separate store or a settings file. |
| Transport | CLI child processes and a local tool connection | Does not change the parent environment or decide which tools Pi permits. |

## Two kinds of changes

**Context limits are live.** The effective window is the smaller of native capacity and the first
available limit: exact model override, provider default, then native capacity. The server retains native
values separately, so raising a limit does not require discovery. An override survives a model's absence.
The provider does not change the CLI's own compaction or output limits.

**Launch settings belong to a logical session.** Provider authorization carries a versioned snapshot of
the revision, effective network choice, native tool allowlist, sandbox and telemetry flags, idle interval and tool wait interval.
The worker validates it when creating a session. A missing or invalid snapshot prevents launch. The channel
is trusted inside Pi; the snapshot is neither a credential nor part of the CLI environment.

- Reopening the CLI after idle release or a tool change resumes the same logical session with its original snapshot.
- A replacement worker can resume an idle conversation only if its current launch snapshot matches the
  saved fingerprint. A policy mismatch or changed history prefix starts a new session under current policy.
- Saving settings does not terminate a running turn or replay an open tool call.

## Conversation continuity

Pi's current model messages are authoritative. An idle checkpoint binds the CLI session ID to a Pi
conversation, initial system prompt, launch snapshot and exact message prefix. The prefix includes response
IDs, roles, visible content, tool IDs and error status. A matching final response ID alone is insufficient:
compaction can replace earlier messages while keeping the latest answer.

The worker consumes the on-disk pointer before advancing the CLI, including on a warm turn. A crash or an
open tool call leaves no reusable checkpoint. A missing CLI session at resume can fall back to replay only
before a prompt has been submitted. Failed inference is never retried by this mechanism.

When Pi aborts an in-flight request, the worker waits up to 1.5 seconds for `cancelled` if no native tools
are enabled and there is no partial answer or pending tool. Only a clean acknowledgement permits a checkpoint
at the end of the input rather than an assistant response. The next request must extend that exact prefix
with a fresh user input and optional system updates. The old process and bridge are always released.

- New and resumed processes receive the current system prompt at open. An already running process receives
  only new instruction updates. The worker resolves tool declarations separately from message text.
- ACP accepts prompt blocks rather than a native role history. Replay labels earlier speakers, calls and
  results (including IDs and failures), preserves ordered text and images, and omits private thinking,
  signatures and tool diagnostics. It does not call tools to reconstruct their output. A UTF-8 byte
  preflight rejects unsafe prompts rather than dropping either old context or the newest request.
- During an open turn, the bridge returns each result to its call and attaches any follow-up messages
  once to the last reply with a session-specific delimiter described in the system instructions. This
  is a formatting convention, not an authorization check. Result size alone never forces a replay.
  The CLI decides whether to show a
  preview and reference the full output on disk. If the message sequence cannot be represented by MCP
  replies, the worker replays Pi's selection with the original launch settings.

A usage count measures a model call, not content equality. To verify a CLI upgrade, compare the selected Pi
messages with the CLI prompt and tool steps. Use independent markers at the start, middle and end of long
results and a code present only in an image. For a preview, check the referenced file
against the original result and verify that an authorized tool can retrieve the middle marker.

## Discovery and failure handling

Discovery asks the CLI for its available models without sending a prompt. The server combines concurrent
refreshes. If discovery fails, it marks the last successful catalog stale and retains it for the lifetime
of the in-memory catalog, without a time-based expiry. With no models available, authorization can retry
with a 15-second cooldown. Invalid settings still block launch. [Operations](OPERATIONS.md) covers recovery.

## Tool boundary

The worker starts a managed agent in a private temporary directory. It checks required capabilities and
the initial command list before sending the user's prompt. These checks detect accidental fallback, not
malicious software. A loopback MCP bridge forwards calls to Pi, where tool permissions are enforced.
When the wait interval elapses, the agent can wait again for the same result without starting another call.

The provider gives the managed agent an explicit list of native tool IDs, empty by default. A single catalog
constrains the UI, storage and launch schema. Both the server and worker reject duplicate or unknown entries.
The list is distinct from Pi tool grants and is never assembled from arbitrary CLI arguments or user YAML.
Native calls may execute without an ACP permission request. If the CLI does request additional authorization
for a native tool, the provider refuses it rather than granting consent on the user's behalf.

## Development

Use Node 26.15.1 or later. From the repository root:

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:page
```

Tests use a scripted ACP peer. Set `CHROMIUM_BIN` to a Chromium executable if needed.
