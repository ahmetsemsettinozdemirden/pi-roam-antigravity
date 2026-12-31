# Antigravity

Use models offered by the signed-in Antigravity CLI in regular Pi sessions and subagents.
Pi manages your history, tools, permissions, context budgets and settings. Antigravity runs its
own agent loop via [ACP](https://antigravity.google/docs/cli/acp/). No standalone chat or API key service.

## Inspired by

**Inspired by and derived from [Edgardo Yoliani's Antigravity plugin](https://github.com/Yoliani/pi-roam-stack/tree/4b94cf662e390f33c0e958b3e97b8acba5768ce9/plugins/pi-roam-antigravity)**,
part of [Yoliani/pi-roam-stack](https://github.com/Yoliani/pi-roam-stack) (MIT). This independent fork retains
the original [license and copyright notice](LICENSE). It directly adapts upstream code for the ACP transport,
MCP bridge, session/transcript handling, provider registration and tests. The approach of holding MCP tool calls open was inspired
by [Rahularya01/pi-antigravity](https://github.com/Rahularya01/pi-antigravity).

## Start

1. Install [Antigravity CLI](https://antigravity.google/docs/getting-started) on the Pi host and run
   `agy login`. Make `agy` available on Pi's PATH or set `PI_ANTIGRAVITY_COMMAND` to its executable.
   Tested with AGY 1.6.6. The CLI handles credentials and your Google plan's limits apply.
2. Install this repository's root directory as a local plugin in Pi Roam. The plugin retains the
   `edgardo.antigravity` identity for existing providers. Do not install it alongside the upstream plugin.
3. In Settings, open **Antigravity** at Pi scope. Check model discovery, then choose a model in a normal Pi chat.
   Only a Pi owner may edit the provider policy. **Refresh models** runs discovery, not a paid test prompt;
   a successful discovery does not guarantee that a model will answer.

**Upgrade warning:** do not replace an installation that uses standalone Antigravity Conversation things,
including archived ones. This provider-only fork neither displays nor migrates them. Export them or keep the
old installation first. Normal Pi sessions are separate. Wait for active turns to finish before applying.

## Settings

- **Network:** enter a local HTTP or Clash mixed port (1–65535), or leave blank to inherit the environment.
  No arbitrary hosts, credentials or CLI arguments. Explicit ports set both cases of HTTP(S)_PROXY on AGY
  children only. Loopback is added to both NO_PROXY lists for the Pi MCP bridge. A deployment override
  `PI_ANTIGRAVITY_PROXY` (`inherit` or `http://127.0.0.1:PORT`) wins over saved settings and locks the field.
  Save, refresh discovery and use a **new session** for network changes.
- **Model context:** whole tokens, minimum 65,536. A model override replaces the provider default; blank
  means inherit, blank default means native. Neither can enlarge the discovered window. Limits affect Pi's
  next model lookup, not AGY's physical context, its own compaction or an in-flight turn. Unlisted overrides
  remain editable. The output estimate remains 64,000 tokens.
- **Runtime:** request the AGY terminal sandbox and disable telemetry by default. Idle time controls process
  release, not deletion of Pi history. MCP wait determines when a slow tool returns a continuation handle.
  Changes affect new logical sessions. An active session reopening ACP keeps the same launch policy.
- **Migration:** the server imports `~/.config/pi/edgardo.antigravity.json` and
  `~/.config/pi/edgardo.antigravity.proxy` on first use only. Invalid files block launch until corrected
  and reloaded or explicitly replaced by an owner. Later changes live in Chord, not those files. The old
  files remain for rollback; new preferences don't sync back.

The provider-specific probe and saves require a human Pi owner. Pi's built-in model refresh remains available
to people with the provider's manage permission. Concurrent probes share a discovery run. After a failure,
the last successful catalog can still be used while the server catalog is live (no time-based expiration).
If there is no catalog, authorization can retry with a 15-second cooldown. Fix sign-in or the proxy, then refresh.

## Architecture

```mermaid
flowchart LR
  UI[Pi Settings] -->|Owner + revision| Store[Provider Thing / Chord]
  Store --> Policy[Policy]
  Policy -->|Budget| Catalog[Effective models]
  Catalog --> Pi[Pi Session]
  Policy -->|Launch snapshot| Worker[Provider worker]
  Pi --> Worker
  Worker <-->|ACP| AGY[Managed Antigravity agent]
  AGY <-->|Loopback MCP| Tools[Pi tools / Code Mode]
  Policy -->|Network| Discovery[Model discovery]
  Discovery -->|Native models| Catalog
  AGY --> Network[Inherited network or local proxy]
  Discovery --> Network
```

See the [architecture and lifecycle decisions](ARCHITECTURE.md). The worker reads a validated, versioned
snapshot from the provider authorization channel, never a config file. That channel is trusted inside Pi;
the snapshot isn't a bearer token. No credentials or raw CLI stderr are stored as settings.

The managed agent uses a private scratch directory, an explicit custom agent and Pi's MCP tools. The
initial command and capability checks guard against accidental fallback, not malicious software.
AGY may initialize other locally configured MCP servers. The terminal sandbox is not a sandbox for Pi tools.
The plugin is independent of Google. Review [Antigravity's terms](https://antigravity.google/terms/) before use.

## Development

Use Node 26.15.1 or later. From this directory:

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:page
```

Set `CHROMIUM_BIN` to your Chromium executable if needed. Tests use a scripted ACP peer.
