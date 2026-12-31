# Changelog

## [0.9.0] — Session Continuity

- Reject oversized ACP prompts before the CLI can silently drop the newest user instruction. Leave model
  windows and MCP result sizes unchanged.
- Resume matching CLI conversations across worker restarts and confirmed, clean cancellations. Cache only
  single-use session pointers and verification metadata, never conversation text or credentials.
- Mark user follow-ups attached to Pi tool results with a per-session delimiter and tell the model how
  to distinguish them from ordinary tool output.

## [0.8.0] — Faithful Context

- Preserve ordered text and images during continuation, replay and follow-ups sent with tool results.
  Keep tool call IDs, error status and full result text instead of clipping replay by character count.
- Rebuild from Pi's selected history when the prefix changes, even if the latest answer survives compaction.
  Use current instructions on open without replaying obsolete system updates.
- Send complete tool results over MCP and leave previews to the CLI, keeping the active turn open
  regardless of result size. No new settings or storage changes.

## [0.7.0]

- Pi owners can select native Antigravity tools individually. All are off for new installations and upgrades.
  The choice applies to new provider sessions. The plugin does not auto-approve native permission requests.
- Migrate the existing provider policy in place, preserving network, runtime and context settings.
- Describe network settings by the supported proxy protocol, clarify tool wait and idle settings,
  and separate deployment and troubleshooting from the quick start.

## [0.6.0]

- Provider only. Removes the standalone Conversation kind, UI, agent tools and runner. Check for saved
  standalone conversations before upgrading; there is no conversion or deletion of their data.
- The existing provider now has native Settings. The Pi owner can set per-model and default context limits,
  a loopback HTTP proxy, sandbox and telemetry flags, idle time and MCP wait. Import 0.5 files once.
- Settings are versioned and saved atomically. The catalog keeps native windows and derives rows and definitions
  from the current policy. Discovery and new sessions share the network policy; resumes keep their snapshot.

## [0.5.0] (local)

- Breaking: the model provider is Pi-managed only. Remove `providerMode` from the provider JSON before
  upgrading. Standalone conversations, proxy settings, model IDs and stored things are unchanged.
- Set `maxContextWindow` globally and override by exact model ID in `modelOverrides`. Refresh models to
  publish the effective windows to both Pi's picker and runtime. Native capacity remains the upper bound.

## [0.4.0] (local)

- Model-picker sessions default to a private pi-managed agent with Pi's prompt and MCP tools. Request AGY's
  terminal sandbox and disable telemetry for that process. Explicit standard mode restores the old behavior.
- Check HTTP MCP, prompt append and the initial command list on open and resume. Don't retry as the default
  agent on incompatibility. Report AGY's known no-usage executor construction failure as an error.
- Standalone Antigravity conversations and model discovery still use plain ACP.

## [0.3.3] (local)

- Keep AGY's model names unchanged. Pi Roam already displays the provider next to the model.

## [0.3.2] (local)

- Optional local HTTP proxy for all AGY subprocesses, including model discovery and independent conversations.
  Keep loopback MCP requests direct. Invalid explicit settings fail at launch instead of silently going direct.

## [0.3.1] (local)

- The model provider now opens a fresh Antigravity session if its previous reply is missing from Pi's context.
  Ordinary follow-ups, including changes to Pi's instructions, still reuse the session.
- ACP cancellation now reports an aborted reply. Refusal, a turn request limit and unexpected stop reasons
  report errors rather than successful answers. Partial text is kept, but the next turn starts fresh.

## [0.3.0]

- Antigravity's answers are drawn as Markdown, with Copy.
- After `agy login`, the next request finds the sign-in; Refresh models is no longer needed first.
- A turn cut off by a restart of Pi or a reload of the plugin keeps what it said until then (stored every two seconds),
  and the conversation says that it was cut. Before, only your message was left.
- A question shows the change it asks about also when only the call before told it, and a call's line shows the lines an
  edit takes out and puts in.
- Calls left open by a stopped or failed turn read "cancelled" instead of running on.
- A folder may be written `~/project`.
- Stop while a model request starts no longer leaves a local server open, `agy` leaves no child process behind when it
  has to be killed, and a request whose scratch folder can't be made fails instead of waiting forever.

## [0.2.0]

- Antigravity as a model provider: its models in Pi's model picker, with Pi's tools, approvals and transcript.

## [0.1.0]

- Antigravity conversations over `agy acp`: streaming, approvals, models and modes, Stop, resume.
- Agent tools: `make`, `prompt`, `read`, `stop`.
