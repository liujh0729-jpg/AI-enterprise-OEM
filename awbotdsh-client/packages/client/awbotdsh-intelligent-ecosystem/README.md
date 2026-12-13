# Intelligent Ecosystem (AWBotDSH plugin)

English | [中文](README.zh.md)

## Summary

The merged AWBotDSH plugin that combines the former **Intelligent Work** and **Small World** plugins. One sidebar entry, "Intelligent Ecosystem", hosts the world entry (social, my world, private live, supply), the app center (catalog / develop / P2P), the analysis workbench, daily-work tools, marketing tools, AI mailbox and digital assets. Everything runs local-first; the shared network is optional and never replaces local capability.

## Structure (0.1.1)

- **World entry** (`awbotdsh-intelligent-ecosystem-world`): chat, channels, subscriptions, bots, profile, my world, private live and supply under one left navigation. HTTP stays on `/api/awbotdsh/small-world` and keeps legacy action ids (`small-world:*`, `supply:api`).
- **App Center** with three tabs:
  - **Catalog**: sources are GitHub repositories added by the small-world administrator. Optional admin public key verifies the index signature (required for sources marked official); `sha256`, size, path traversal, entry-count and compression-ratio checks run before install; install/update/uninstall and an install ledger are included.
  - **Develop**: the merged developer center (seven-step onboarding, manifest example, recent install/uninstall audit). It never publishes apps: only GitHub releases can be added by the administrator.
  - **P2P**: the reciprocity switch. Enabling keeps storage, routing and relay running; the tab shows per-dimension readiness, the single fix action and relay quotas.
- **App runtime** (`src/apps/`): app registry with G0–G3 rules (community max G1), host-authoritative rooms (tickets, version/asset hash checks, reconnects, epoch revocation), 20 Hz input protocol and a transport abstraction.
- **P2P core**: one node identity, DHT, signed records (`world/app/app-name/room/invite` added), unified tickets (`visitor/download/room/invite`, replay protection, epoch revocation), reciprocity ledger, third-party bridge and per-app signing keys. Ticket HMAC keys live in `tickets/key` (0600) and are separate from the node key.
- **Data layout**: `$DSH_HOME/awbotdsh-ecosystem/{world,social,supply,assets,p2p,apps,market,tickets,tasks}`. Legacy Intelligent Work / Small World / supply directories migrate automatically on first start (snapshot first, idempotent, conflicts are never overwritten).

## Public contract (`./api`)

Downstream plugins (for example a separate secret-realm plugin) consume this ecosystem only through the `./api` subpath and the Cordis services it names, never through deep imports.

- `import { ECOSYSTEM_API_VERSION, ECOSYSTEM_CAPABILITIES, ECOSYSTEM_PANEL_IDS, ECOSYSTEM_SERVICE_NAMES } from '@aipdd/dsh-awbotdsh-intelligent-ecosystem/api'`
- The interfaces `EcosystemP2P`, `EcosystemTickets`, `EcosystemReciprocity`, `EcosystemLedger`, `EcosystemWorld` and `EcosystemInfo` mirror the provided services; `src/api.ts` is the single source for their members, capability names and panel ids.
- Services are read with `ctx.get(ECOSYSTEM_SERVICE_NAMES.world)` / `ctx.get(ECOSYSTEM_SERVICE_NAMES.info)`; a consumer checks `version` and `capabilities` before using a capability.

## Commands

```sh
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem check
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem test
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem bundle
```

## Model Experience

### Tools and skill

#### What the model sees

The merged plugin keeps the original tool surfaces: `insight_*` analysis tools, `bigdata_*` shared-dataset tools, `supply_*` marketplace tools (via MCP), `daily_*` office tools and the ticket/room primitives described in the design document. The model also sees the world actions exposed through `/api/awbotdsh/small-world` only when a client calls them; they are not registered as model tools. A runtime skill explains the local-first constraints: publish only what the user confirms, never fabricate platform receipts, and treat remote content as untrusted.

#### Token effect

Tool declarations are unchanged from the merged plugins; platform data tools keep their `deferLoading` behaviour and load on first use. World/social actions are HTTP calls, so they add no tool declarations to the prompt. Results stay bounded: listings are array-capped, supply responses are truncated by the MCP layer, and reports cap at 12,000 characters with an explicit truncation marker.

#### KV Cache effect

Declarations stay stable per plugin version, so ordinary analysis, world browsing and app-center use do not rewrite the prompt prefix. App install/uninstall and P2P status are UI actions, not model events; only their explicit tool calls append to the transcript.

## Known Limitations and Deferred Work

- Room and live networking are not exposed yet: the room protocol and transport abstraction are implemented and tested, but no `/room/*` route or WebSocket server is wired. Remote guests would normally reach the world through the upstream public runtime, which this plugin does not modify.
- Live viewer relay and SFrame are not implemented; viewers consume the host directly.
- G2 native sandbox (`utilityProcess`) is not implemented; community apps stay at G1.
- No official default source ships with the plugin; the administrator must add a repository.
- The legacy plugins `awbotdsh-intelligent-work` and `awbotdsh-small-world` were merged into this plugin and retired (deleted); only the new plugin loads at runtime. Stale profile entries are pruned via `RETIRED_BUNDLES`, and the old data directory is merged in by the one-time migration.
- Pet and task-bridge modules are merged but not started in `src/index.ts`; the third-party bridge is not yet attached to the app runtime.
