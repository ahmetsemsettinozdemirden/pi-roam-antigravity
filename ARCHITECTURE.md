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
- After worker restart, history divergence or compaction that changes the prefix, a new session starts
  from Pi's current history and current policy. No CLI session ID needs to survive a worker restart.
- Saving settings does not terminate a running turn or replay an open tool call.

## Conversation continuity

Pi's current model messages are authoritative, not the visible transcript or the contents of an old CLI
session. The worker retains a response ID, message count and digest of the corresponding prefix, not a
second message store. A matching ID alone is insufficient: compaction can replace earlier messages while
keeping the latest answer. A mismatch discards the CLI session before replay.

- New and resumed processes receive the current system prompt at open. An already running process receives
  only new instruction updates. The worker resolves tool declarations separately from message text.
- ACP accepts prompt blocks rather than a native role history. Replay labels earlier speakers, calls and
  results (including IDs and failures), preserves ordered text and images, and omits private thinking,
  signatures and tool diagnostics. It does not call tools to reconstruct their output.
- During an open turn, the bridge returns each result to its call and attaches any follow-up messages
  once to the last reply. Antigravity CLI 1.6.7 shortens MCP text above 10 KiB to a preview with a file
  reference. If a reply would exceed that size or cannot represent the message sequence, the worker
  replaces the ACP session and replays the full Pi selection with the original launch settings. This is
  a transport decision, not a limit on Pi history. It can cost a cache miss.

A usage count measures a model call, not content equality. To verify a CLI upgrade, compare the selected Pi
messages with the CLI prompt and tool steps. Use independent markers at the start, middle and end of long
results and a code present only in an image. Check what the model reads as well as what the CLI records.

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
