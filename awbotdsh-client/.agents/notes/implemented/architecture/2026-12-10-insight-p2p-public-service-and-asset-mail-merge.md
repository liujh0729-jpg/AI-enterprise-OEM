# Agent Note: Insight P2P as a plugin-public service, with asset and mailbox consolidation

Status: implemented

English | [中文](2026-12-10-insight-p2p-public-service-and-asset-mail-merge.zh.md)

## Problem

Three capabilities that belong to one product area lived in three places and shared none of their plumbing.

The mailbox engine (`imapflow`, `mailparser`, `nodemailer`, six host modules and a large panel component) sat in `awbotdsh-small-world`, a social plugin, and kept its passwords in a Windows-only DPAPI vault. The digital drive (a ~1000-line SQLite store, a content-addressed file store, a React panel and its own DHT asset records) sat in the same plugin. A second digital-asset panel (local sync folders plus a cloud OSS or platform source) sat in `awbotdsh-api-link`. A user who wanted to manage mail or files for their work had to think in terms of social-world and platform-link boundaries that own nothing of that work.

The P2P machinery was equally mis-owned. `awbotdsh-insight` already carried a complete P2P stack under `src/bigdata/p2p/` (Kademlia DHT, signed record store, peer server, piece serving, token verification, LAN discovery), wired as an implementation detail of the big-data business. The small world ran a second, independent DHT for asset records. Environment-level P2P settings (`ctx.p2pEnv`) were already shared through `awbotdsh-api-link`, so two P2P stacks and two asset ledgers read one configuration.

Inside `awbotdsh-insight`, the same code was written several times: two model-gateway wrappers, three atomic JSON settings files, three JSON stores, and an IPv6 gate that lived under `bigdata/` although it is a general network capability.

## Decision

### P2P is a plugin-public service

`awbotdsh-insight/src/p2p/` (moved from `src/bigdata/p2p/` with `git mv`, plus the IPv6 gate moved out of `bigdata/`) is one plugin service, `awbotdshP2P`, with the faces node information, signed-record publish/find, asset publish/find/search and piece transfer built on `@deepseek-ai/dsh-p2p-core`. Businesses consume the service and the `ctx.p2pEnv` configuration; they do not import the protocol modules directly. Big-data exposes its live node and identity (`dhtNode()`/`identityNode()`); when big-data is not running the facade degrades to "P2P not started" errors instead of minting a second identity.

The origin (母机) is a per-business declaration, not a global switch. Each consumer declares `origin: 'required' | 'optional' | 'none'`; `admit()` enforces it, and an `optional` or `none` business works with no origin configured, never falling back to an official channel silently.

- Big-data shards, shared corpus and prospect mining: `optional` — with an origin they use the verified Registry/Manifest and official channel; without one they run pure DHT plus LAN discovery (`DEFAULT_ORIGIN_BASE` is empty).
- Digital assets: `none` — asset records are self-signed (`kind: 'asset'`, key `asset:<fileSha256>`), keyword discovery uses `asset-name` token records, reciprocity uses the `p2p-core` `CreditLedger`, and nothing reads a Registry or trusts a publisher allowlist.
- The mailbox uses no P2P.

### Mailbox moved to Insight

`awbotdsh-insight/src/mail/` holds the six migrated modules; imapflow, mailparser and nodemailer moved with them into the Insight manifest. Passwords go through the host `ctx.credentials` service (names `MAILBOX_MAILBOX_<accountId>_<KIND>`), replacing the Windows-only DPAPI vault; `MailStore` reads secret presence through an async `refreshSecrets` snapshot. State lives in `$DSH_HOME/awbotdsh-insight/mailbox`, imported from the old directory on first start. The panel is a rewritten React surface registered by the Insight client (`awbotdsh-insight-mail` sidebar entry) over `/api/insight/mail`, and the mail timer belongs to the Insight plugin lifecycle. The small world carries no mailbox tab, route, timer, copy, styles, tests or dependencies.

### Digital assets moved to Insight

The cloud-drive core stays JavaScript (`src/assets/drive.js`, `files.js`; the host tsconfig sets `allowJs` with `checkJs: false`): DSH plugins support both languages and a moved file keeps its format. The ledger lives in `$DSH_HOME/awbotdsh-insight/assets/assets.sqlite` with blobs under `files/objects/<sha256>`. First start migrates the old `world.sqlite` drive rows and referenced file blobs by copy → verify (counts, sha256, share token hashes) → release source references → delete drive rows, with `migration.json` recording the post-migration fingerprint so a re-run is a no-op and any failure leaves the source intact. Content-attachment files in the world database are untouched.

The Insight assets panel is one React surface with three tabs — local assets (drive items plus the api-link sync folders), cloud assets (platform or one OSS), and network asset search (DHT name-index keywords or exact sha256). The api-link assets main panel and sidebar entry are removed; its cloud-asset settings card and `/api/platform/link/assets/*` backend stay. Public access keeps the old contract: `/s/<token>` and `/api/drive/share|piece|download/<token>` are served by Insight routes with the migrated `token_hash` values, so pre-existing links continue to work. Seedable migrated assets are re-published under the Insight node identity; old small-world asset DHT records expire within 24 hours and are not read.

### Shared helpers extracted

One model-gateway wrapper (`src/llm.ts`) now serves both insight and marketing; the marketing differences (continuation, platform/local provider labels, dedicated unconfigured-model wording) are explicit `LlmRunnerOptions` and `src/awb-marketing/llm.ts` is a thin typed adapter. One atomic JSON helper (`src/shared/json-store.ts`) backs the three settings modules and the three JSON stores, and the assets root derives from the single `pluginRoot()`.

## Alternatives considered

**Keep the mailbox and drive in the small world and only add a search tab.** Rejected by the owner: mail and files serve work, not social life, and the P2P stack they need already lives in Insight.

**Keep the small world's DHT for assets and let Insight keep big-data's DHT.** Rejected because two P2P stacks would keep reading one shared environment configuration and would keep two asset identities per machine.

**Make the origin mandatory for the public P2P service.** Rejected because digital assets have no publisher and no official channel; requiring an origin would invent a central dependency the business does not have.

**Copy instead of move the drive data.** Rejected by the owner; the copy-verify-then-delete sequence with a failure that leaves the source intact keeps the move safe.

**Read legacy small-world asset records for a transition period.** Rejected: it keeps two node identities alive, and the 24-hour TTL plus re-publishing already preserves seeding.

**Convert the migrated drive JavaScript to TypeScript.** Rejected: DSH plugins support both languages, the 393 strict-mode errors were typing the SQLite-shaped loose rows, and the owner's standing rule is not to rewrite moved code that does not need it.

## Consequences

- One ledger, one UI and one P2P stack own assets; the small world keeps only its social/live/supply surfaces. The plugin version lines move together: insight 0.4.0, small-world 0.8.0, api-link 0.2.4, with `DEFAULT_PROFILE_PLUGINS` matching.
- Two owners for one fact remain by design: the asset ledger and UI belong to Insight while OSS credentials and sync roots stay in api-link. The effective cloud source is a single value read through the api-link route.
- Migration runs once per machine on first start and is best-effort: a locked or broken source database logs a warning, keeps the service running, and retries on the next start.
- The React mailbox rewrite ports the old panel's behavior one action at a time; its 130 migrated tests and the drive behavior tests (including an end-to-end share-download with piece verification) pin the carried-over semantics.
- Cross-module narrowing helper sets (`src/common.ts`, `src/knowledge/narrow.ts`, the host-kit narrow) are deliberately not merged in this change: their call sites depend on differing truncation and fallback semantics, several owning files are under concurrent edits, and unifying them would be a behavior-widening refactor beyond this consolidation's scope.
