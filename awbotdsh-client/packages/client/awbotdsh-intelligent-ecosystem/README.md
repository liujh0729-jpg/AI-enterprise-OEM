# Intelligent Ecosystem (AWBotDSH plugin)

English | [中文](README.zh.md)

## Summary

The merged AWBotDSH plugin that combines the former **Intelligent Work** and **Small World** plugins. One sidebar entry, "Intelligent Ecosystem", hosts the world entry (social, my world, private live, supply), the app center (catalog / develop / P2P), the analysis workbench, daily work (tender, bid, Word, PPT, Excel, tables, mind map, flowchart, prototype, coding card, meeting), marketing, the AI mailbox, the knowledge base and digital assets.

The operating stance is "local first + optional shared network + official fallback": collection, analysis and reports run on this machine; joining the shared big-data network unlocks member-contributed shards; an optional official channel covers freshness or sensitive completion (user-configured AIPDD API key). The plugin data root is `$DSH_HOME/awbotdsh-ecosystem`; the former `awbotdsh-intelligent-work` and `awbotdsh-insight` directories are **migration sources only** and are merged in once on first start.

## Structure (0.2.1)

- **World entry** (`awbotdsh-intelligent-ecosystem-world`): chat, channels, subscriptions, bots, profile, my world, private live and supply under one left navigation. HTTP stays on `/api/awbotdsh/small-world` and keeps legacy action ids (`small-world:*`, `supply:api`). World data lives under `$DSH_HOME/awbotdsh-ecosystem/world` (`AWBOT_SMALL_WORLD_DATA_DIR` still wins when a deployment already points elsewhere).
- **App Center** with three tabs:
  - **Catalog**: sources are GitHub repositories added by the small-world administrator. Optional admin public key verifies the index signature (required for sources marked official); `sha256`, size, path traversal, entry-count and compression-ratio checks run before install; install/update/uninstall and an install ledger are included.
  - **Develop**: the merged developer center (seven-step onboarding, manifest example, recent install/uninstall audit). It never publishes apps: only GitHub releases can be added by the administrator.
  - **P2P**: the reciprocity switch. Enabling keeps storage, routing and relay running; the tab shows per-dimension readiness, the single fix action and relay quotas.
- **Meeting** (`src/meeting/`): invite-only small rooms. A meeting type is chosen at creation and caps the room: video 6 people, screen + voice 8, voice-only 12. The host issues one-time invite codes; a guest joins only with a valid code and a join message signed by the local P2P identity. The host node is the signaling node, and signaling is forwarded only between room members.
- **App runtime** (`src/apps/`): app registry with G0–G3 rules (community max G1), host-authoritative rooms (tickets, version/asset hash checks, reconnects, epoch revocation), 20 Hz input protocol and a transport abstraction.
- **P2P core**: one node identity, DHT, signed records (`world/app/app-name/room/invite` added), unified tickets (`visitor/download/room/invite`, replay protection, epoch revocation), reciprocity ledger, third-party bridge and per-app signing keys. Ticket HMAC keys live in `tickets/key` (0600) and are separate from the node key.
- **Data layout**: `$DSH_HOME/awbotdsh-ecosystem/{world,social,supply,assets,p2p,apps,market,tickets,tasks}`. Legacy Intelligent Work / Small World / supply directories migrate automatically on first start (snapshot first, idempotent, conflicts are never overwritten).

## Public contract (`./api`)

Downstream plugins (for example a separate secret-realm plugin) consume this ecosystem only through the `./api` subpath and the Cordis services it names, never through deep imports.

- `import { ECOSYSTEM_API_VERSION, ECOSYSTEM_CAPABILITIES, ECOSYSTEM_PANEL_IDS, ECOSYSTEM_SERVICE_NAMES } from '@aipdd/dsh-awbotdsh-intelligent-ecosystem/api'`
- The interfaces `EcosystemP2P`, `EcosystemTickets`, `EcosystemReciprocity`, `EcosystemLedger`, `EcosystemWorld` and `EcosystemInfo` mirror the provided services; `src/api.ts` is the single source for their members, capability names and panel ids.
- Services are read with `ctx.get(ECOSYSTEM_SERVICE_NAMES.world)` / `ctx.get(ECOSYSTEM_SERVICE_NAMES.info)`; a consumer checks `version` and `capabilities` before using a capability.
- Capability services (contract v2): `world`, `p2p`, `tickets`, `reciprocity`, `ledger`, `apps`, `identity`, `content`, `knowledge`, `documents`, `diagrams`, `runner`, `mail`, `appCenter`. External plugins read them through `ECOSYSTEM_SERVICE_NAMES` + `ctx.get` and gate on `ECOSYSTEM_CAPABILITIES`; `/api` exports types and constants only, and results are DTOs rather than internal project models.
- Internally the plugin is split by domain, and domains collaborate only through the target domain's `src/<domain>/public.ts` surface. `node scripts/check-plugin-architecture.mjs` enforces type-only `api.ts`, knowledge-internal boundaries, cross-domain deep imports and legacy data roots, and is part of `pnpm check`.

## Features

- **Hotspot analysis**: configure keyword search pages, topic pages, creator pages or custom sites; collect public titles, summaries and visible interaction counts; group by keyword, compute a heat score and stage (emerging / rising / peak / declining), and browse dashboard, rankings, detail, library and AI report.
- **Trend analysis**: configure ecommerce listing pages, store pages or custom sites; collect prices, sales, reviews and element/color tags; compute element heat, color share, price bands, new-arrival share and the red-ocean/blue-ocean quadrants.
- **Collection paths**: host web search/fetch plus the host model extracting public pages; CSV/JSON paste or a single public link fetch. Rows deduplicate by URL, and every round leaves a collection run.
- **Optional media API collection (billed per call)**: when enabled in settings, Xiaohongshu / Douyin / WeChat official-account hotspot sources go through the `awbotdshMediaApi` channel provided by `awbotdsh-api-link`, returning platform titles, authors and interaction counts instead of relying on page structure. Off by default; each successful query counts once (empty results and each cursor page count too), so scheduled subscriptions keep consuming points or AWcoin while enabled. When the capability plugin is absent or the switch is off, web search stays in place.
- **Comment signal analysis**: one call reads the public comments of one item and returns demand-word frequency, question share and top-liked samples. This is rule-based counting, not sentiment judgment; WeChat official accounts return featured comments only and Douyin requires an `aweme_id`; results are not stored, and each cursor page is billed separately.
- **Local scheduling**: subscriptions can run daily or weekly; while the plugin process is alive it checks every minute and collects when due.
- **Agent-callable**: the plugin registers domain-prefixed tool families (collection and analysis, platform marketing data, ecommerce intel, prospects, asset research and scorecards, daily work, knowledge, local security analysis, shared big data, marketing) plus runtime skills. Tool names, counts and resident/deferred split live in `src/tools.ts` and each `src/**/tools.ts`; skill bodies live in `src/skill.ts` and `src/awb-marketing/skill.ts`. This file does not copy those lists.
- **Prospect mining (P2P business)**: query enterprise / buyer / business-person / creator / POI rows from shared datasets under a field allowlist, map them into candidates in a local prospect pool, then run AI intent scoring, outreach scripts, status management and CSV export. Queries obey the same shard-storage and seeding gates; nothing is downgraded or fabricated.
- **Shared big data (P2P shards)**: join Origin protocol v1 datasets through the Registry/Manifest; shards download as immutable SQLite files and pass both piece-level and whole-file verification. Queries unlock only after this node holds the shards, passes integrity review, seeds with a live listener and a fresh heartbeat. Members carry shard storage and operation themselves; no contribution means no query. Contribution backflow requires provenance declarations; service statistics, a result-watermark ledger and revocation are included.
- **Official data tools**: read-only platform marketing capabilities (acquisition leads and dashboards, SEO keywords/clustering/rank history/competitors, BI datasets and questions, content library, distributed content, marketing context, GEO reports) go through the official channel with the same AIPDD API key used by the supply plugin. They declare `deferLoading` so they do not occupy the context up front.
- **Ecommerce intel (local + shared)**: featured/hot ordering, a daily digest and creator aggregation over collected rows; heat = `10×log10(1+likes+3×comments+5×shares) × time decay`. The intel tools load lazily and never touch third-party data sites.
- **Asset research and credit modeling**: pure calculation tools (metrics and correlation, concentration, import preview, scorecards, ABS waterfalls) that make no network requests and read no third-party sites. Entry: main panel "Assets and finance → asset research".
- **One local database, several sources**: local collection, manual import/fetch and the P2P shared layer all write the same local database; analysis reads only that database. The shared layer is optional: when stopped or unreachable, collection, import, hotspot, trend and ecommerce intel keep working. Collection enqueues contributions automatically; contributing needs a source declaration, and querying the shared layer needs shard storage and seeding duty first.
- **Daily work**: entries on the workbench home. Tool surfaces are split by card, and `src/daily/tools.ts` plus `src/daily/{code,mindmap,flowchart,prototype}/tools.ts` are the single source for each card's tools.
  - **Coding card**: bind a local project directory, create one from one of four templates (static web page, Node HTTP server, Python CLI, WeChat mini-program), or clone a Git repository (`git clone --depth 1`); rename, remove, open the directory in the system file manager and locate artifacts. Stacks are detected automatically (Web / WeChat mini-program / Android / Flutter / Node / Python and executable presets including Taro, uni-app and Django); when `package.json` exists every script is listed for one-click runs. Install, dev, build, test and custom commands run in the background through the host shell. **Known package.json scripts and template presets start without confirmation; any custom command requires a second confirmation (二次确认, `confirm: true`) and otherwise only returns the command and cwd without starting a process. Each run defaults to a 120-minute limit, adjustable from 1-480 minutes; on expiry the process is force-stopped and the run is marked `timeout`.** Logs stay local, preview ports are detected from output, and log text is redacted before return (private-key blocks, JWT, Authorization, `KEY=value` secrets, `sk-` tokens). Web preview captures a headless screenshot with the local Chrome/Chromium reported by the environment monitor. Git branch / latest commit / change list are readable and `git init` is available; built artifacts can be listed and packed into a local `tar.gz`; mini-program projects open WeChat DevTools through the official CLI, with screenshot, page path and console errors read over the automation port; Android projects install and launch the latest APK through adb, read screenshot / visible text / clickable centers / crashes / runtime logs, and tap by coordinate or visible text, type ASCII text, swipe or send back/home/enter. Screenshots preview inside the card and logs copy with one click; task presets (fix a bug / add a feature / write tests / improve UI / explain code) are provided for copying. Nothing runs in the cloud and nothing is deployed; deliverables stay local.
  - **Environment monitoring**: the coding card reads toolchain status from the host environment monitor (`awbotdshEnv`, provided by `awbotdsh-api-link`), which reports Node, Python, Git, WeChat DevTools, Android JDK/SDK/emulator, Flutter and the Chromium rendering core. Missing items install per item and the latest status is re-read; without the monitor mounted the card is read-only and names the missing capability. On Windows, Git / JDK 17 / Flutter / WeChat DevTools / Android SDK / Android emulator install with one click (SDK and emulator are about 2GB, accept official licenses and create an AVD); macOS and Linux keep detection plus official download guidance.
  - **Tender search**: tick one or more public sources (built-in China Government Procurement, the national public-resource trading platform, the China Tendering and Bidding Public Service Platform and others; custom sites can be added), combine keywords / region / time window, and let the host model extract structured rows (project, buyer, budget, deadline, source link). Results save idempotently by "project name + buyer" into a **local or online** data table; the user picks the destination when saving.
  - **Bid writing**: paste the tender text and set a target word range → read the response outline (generate a conventional outline when the document structure cannot be read) → user confirms the outline (chapters, weights, target words, prompts, bound skills and knowledge) → generate chapter by chapter or all at once, then export Markdown or Word; generated chapters can also be copied into AI Word for further editing.
  - **AI PPT**: paste material (text / Markdown / report / existing outline), pick a visual style (8 presets with palettes and fonts) and a target page count → read or plan the outline → user confirms the outline (titles, page types, intent, prompts, bound skills and knowledge) → generate page by page or all at once, then edit titles, bullet levels, two-column layout and speaker notes → export an editable PPTX or Markdown; with "Office native preview" enabled the deck exports into the session workspace `ai-docs` for native editing.
  - **AI Word**: paste material and set a word target → read or generate the outline → confirm and generate chapter by chapter; each chapter body is editable in place and chapters can be added, removed, reordered and bound to prompts, skills and knowledge → export DOCX or Markdown. Bid chapters can be copied into an AI Word document for manual refinement; with "Office native preview" enabled the document exports to `ai-docs`.
  - **AI Excel**: import `.xlsx` (the desktop client converts legacy `.xls` automatically) and browse sheets and the grid; edit a cell value or formula in the formula bar, or give a natural-language instruction for VLOOKUP / SUMIF / IF formulas, range fill and row/column insertion, preview the change summary before writing; manual edits and AI instructions write the same model. The host LibreOffice engine can recalculate formulas and fill cached values; export XLSX / CSV. Macro-enabled `.xlsm` and external workbook references are rejected.
  - **Mind map**: create or import `.xmind`, edit text, notes, labels, icons, links, collapse state, free topics, summaries, boundaries and relationships on the canvas or in the outline; seven structures, six built-in themes, multiple sheets, autosave, zoom and keyboard shortcuts. The canonical file is `mindmap.json`, with a Markdown outline that people and models can edit; export Markdown, SVG, PNG, JPG, PDF, `.xmind`, JSON and the outline.
  - **Flowchart**: a separate local tool with its own storage, editor and export. Nine shape kinds, polyline/straight/curve connectors, dashed lines, start/end arrows, labels, port selection, node duplication, templates, autosave, zoom, undo/redo and JSON source editing; export JSON, SVG, PNG, JPG and PDF.
  - **Prototype**: import Axure RP 11 `.rp` files and read pages, widgets, coordinates, styles, embedded images, dynamic-panel states, interactions, variables and an import report; the list has thumbnails, search and drag-and-drop import, the card previews in an iframe, and `prototype.json` is editable directly or as a text view. Export HTML (single offline file), Markdown, SVG, PNG, JPG, PDF, ZIP and JSON. `.rp` import is one-way and never written back; master pages, repeaters, adaptive views and non-rectangular vectors are best-effort with a report rather than silent loss.
  - **Data tables**: two tabs, a cloud table (CRUD through the platform "data table" API with the platform account) and a local table (local JSON, offline). Field types are identical and rows can move between them. The platform account reuses the knowledge-base login state and does not store a second token.
  - **Meeting**: create an invite-only room (video 6 / screen + voice 8 / voice-only 12), issue or revoke invite codes, see per-member join state, kick a member and end the meeting. Optional STUN/TURN JSON is distributed to guests; leaving it empty keeps LAN/IPv6 direct connections. Meeting state is memory-only: no meeting record, media or chat content is written to disk.
- **Knowledge base (merged from the former knowledge plugin)**: the local knowledge directory is chosen in settings (default `~/Documents/知识库`); the index, import staging and job records live in its `.awbotdsh-kb/` subdirectory. Session curation, file and media import, a knowledge graph and relations, on-demand recall (injecting possibly relevant history as reference material), online knowledge-base search with cited answers, a knowledge center (platform KB sync, internal shared KB sync, industry knowledge packs downloaded over P2P), tool-catalog search and local security analysis (PE/ELF static analysis, strings, disassembly, APK decompilation, timed packet capture; install guidance when an external executable is missing). The `awbotdshKnowledge` service exposes local personas and knowledge lookup parameters to the AI mailbox and other domains.
- **Marketing tools (merged from the former marketing plugin)**: GEO, skill library and long-form writing, SEO, distribution, AI acquisition, WeCom SCRM, creator outreach, Google leads and overseas navigation; panel and API stay on `/marketing` and `/api/marketing`.
- **AI mailbox (originally in Small World)**: multi-account IMAP/POP3 receive and SMTP send with provider presets for personal and enterprise mailboxes; the unified inbox uses a local header index (only subject, sender, time and similar headers; bodies are never stored), groups conversations by "same sender + subject without Re/Fwd", and supports cross-account search and paging. Compose supports cc/bcc, signatures, quick templates, scheduled send and writing server drafts; instant receive uses IMAP IDLE with automatic reconnect; receive rules (skip / summary only / draft only / auto-read) and automatic contact capture are included. Auto-reply is off by default and only applies to letters that produced a draft, bounded by a daily cap, a 24-hour per-sender cooldown and no-reply / mailing-list / bulk exclusions; attachments download on demand. Passwords go only to the host credential service, never to state files or logs.
- **Digital assets**: three tabs in the sidebar. Local assets (root-folder browsing, type and keyword filters, per-file sync to the cloud), cloud assets (platform assets, or one of Alibaba OSS / Tencent COS / Volcano TOS as the effective source), and P2P asset search (keyword hits against the DHT name index or exact `sha256` lookup, downloaded into the local root `p2p-downloads` and verified by `sha256`). Reads and writes are served by the `awbotdsh-api-link` asset service; this plugin keeps the legacy cloud-ledger migration and old share links (`/s/<token>`, `/api/drive/*`) on the same token.
- **P2P public service**: `src/p2p/` is this plugin's public layer (node identity, DHT, signed records, shard transfer, IPv6 gate) exposed as the Cordis service `awbotdshP2P`; big-data shards, digital-asset seeding and knowledge-pack publish/import share one network. Environment configuration is read-only from `ctx.p2pEnv` (`awbotdsh-api-link`); the "Application settings → P2P settings" card is the single switch for every P2P capability here.
- **Task bridge**: pending world items (social actions, pending comments) are mirrored into the host task manager when `schedule` exists, and degrade silently when it does not; bridge state is kept in `tasks/bridge.json` under the ecosystem root.

## Install

Built into the AWBotDSH client by default (`DEFAULT_PROFILE_PLUGINS` plus the `packages/bundle/web-app` dependency); the sidebar shows "Intelligent Ecosystem" after start.

Manual install:

```sh
dsh plugin --profile web add /absolute/path/awbotdsh-client/packages/client/awbotdsh-intelligent-ecosystem
```

## Usage

1. Open "Intelligent Ecosystem" in the sidebar and pick hotspot analysis or trend analysis.
2. Add a source under "Data sources"; social pages take keywords, ecommerce and custom sites take a URL template or site address.
3. Combine sources into a daily/weekly subscription, or press "Collect now".
4. Without a collection channel, paste CSV/JSON under "Manual import" or fetch a single link.
5. Read results in dashboard / rankings / elements / colors / price bands / quadrants, and generate a report with "AI briefing".
6. The sidebar also hosts daily work, meeting, marketing, AI mailbox, knowledge base, digital assets, the world entry and the app center; asset research lives in the main panel group. When a coding-card toolchain item is missing, open the host "Environment monitoring", install it and the card re-reads the status.

Without a configured model, reports fall back to a rule-based version instead of failing. The plugin only calls the host `ctx.llm` and `ctx.web` and never stores a model key.

## Security and boundaries

- **Fetch address policy (SSRF protection)**: before fetching, the target is checked and only public http(s) is allowed. Loopback, private, link-local (including cloud metadata ranges), carrier-grade NAT, reserved and multicast addresses are rejected, with IPv6 coverage for unique-local, link-local, multicast, NAT64 and IPv4-mapped forms; internal names such as `.internal`, `.local`, `.localhost`, `.lan`, `.corp`, `.home.arpa` and single-label hosts are rejected with a readable reason. The shared layer applies the same check when syncing outward; non-public links are stripped to an empty string.
- **Log redaction**: coding-card runtime logs replace private-key blocks, JWT, `Authorization`-style headers, `KEY=value` secrets and `sk-` tokens before returning; log files are pre-created with mode 0600.
- **Prototype and asset CSP**: the prototype preview page sends its own `default-src 'none'` CSP, allowing only inline styles and this plugin's / data-URI images, with scripts registered one by one by content hash (max 8 blocks) so injected scripts cannot run. Thumbnail SVGs and prototype asset responses use a resource CSP with only `img-src`, so an SVG opened directly cannot carry scripts or external links.
- **Credentials**: member tokens, `peer_key`, pairing keys, platform accounts, mailbox passwords and the AIPDD API key live only in the host credential service; big-data settings store non-sensitive parameters only and never write them to the state database or logs.
- **Access surface**: panels and APIs are reachable only by the host owner; web collection handles public pages only, never bypasses login and never collects private messages or post-login content. The meeting guest route is the single anonymous entry: it requires an invite code plus a meeting session token, accepts no cookies and only handles JSON for cross-machine joins.
- **Command execution boundary**: the coding card quotes every shell argument as a literal, rejects newlines and NUL, and restricts clone URLs to http(s)/git@/ssh; the command itself is the user's or the model's chosen script, so the host shell policy and sandbox remain the execution boundary.

## Data

The plugin root is `$DSH_HOME/awbotdsh-ecosystem`:

- Core library: `store.json` (contents, products, runs, subscriptions, prospects, favorites), `settings.json`, `corpus.json` (shared-layer contribution and sync ledger), `analyses.json` (AI-FDE and consulting analysis), `reports/*.md`.
- Daily work: `bid-projects.json`, `word-projects.json`, `ppt-projects.json`, `excel-projects.json`, `local-tables.json`, `tender-sources.json`, `exports/`; per-card directories `mindmaps/`, `flowcharts/`, `prototypes/`, `code.json` and `code-logs/` (run logs), `code-artifacts/` (preview screenshots, headless-browser profile and packed artifacts).
- Meeting: no data directory — rooms, invites and signaling queues are memory-only.
- Mailbox: `mailbox/state.json` (accounts, light index, rules, templates, contacts and auto-reply ledger; account passwords live in the host credential service) and `mailbox/attachments/<account>/<message key>/` (written only when the user saves an attachment).
- Digital assets: `assets/assets.sqlite` (legacy cloud ledger), `assets/files/objects/<sha256>` (content blobs), `assets/migration.json` (migration marker).
- Big data: `bigdata/state.db`, `bigdata/shards/{dataset}/{dim_key}/{dim_hash}/r{rev}.sqlite` (read-only shards), `bigdata/deltas/`, `wm_{peer}.sqlite` (watermark ledger), `bigdata/settings.json` and the Registry/Manifest cache.
- P2P: `p2p/knowledge-tokens.json` (title tokens of published/discovered knowledge packs, at most 512 entries, used to re-query the network after a restart), `tickets/key` (0600), `market/`, `tasks/bridge.json`, `apps/`, `world/`, `social/`, `supply/`.
- Ecosystem migration: `migration-report.json` and `backups/pre-migrate-<timestamp>/<label>/` record the one-time ecosystem migration and keep a pre-migration snapshot of its sources (legacy Small World and supply); the Intelligent Work / Insight file merge only copies missing files.

Supporting directories that keep their historical locations because other features share them:

- Knowledge base: the user-chosen knowledge directory (default `~/Documents/知识库`) with its `.awbotdsh-kb/` index and staging; knowledge settings and the online KB login state stay in `$DSH_HOME/awbotdsh-kb/`; personas stay in `$DSH_HOME/awbotdsh-persona/`.
- Marketing: the merged marketing tools keep `$DSH_HOME/awbotdsh-ecosystem/marketing/` (`settings.json` and `store.json`); the old `awbotdsh-marketing` directory is merged once on first start.

`awbotdsh-intelligent-work` and `awbotdsh-insight` are **migration sources only**: on first start their files are merged under the ecosystem root file by file, existing same-name files are never overwritten, same-content files are skipped (idempotent), and the old directories are left untouched (`awbotdsh-intelligent-work` may still be used by another plugin). The old Small World and `awbotdsh-supply` directories are merged by the one-time ecosystem migration with the same no-overwrite rule.

## Development

```sh
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem check            # tsc -b
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem test             # vitest (tests/)
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem bundle           # tsdown + panels
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem panel            # rebuild the local panel only
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem knowledge:panel  # rebuild the knowledge-center page only
pnpm --filter @aipdd/dsh-awbotdsh-intelligent-ecosystem test:knowledge   # knowledge Node tests
```

Main directories:

- `src/index.ts`: plugin entry; migrates legacy directories, registers services, routes, tools and skills; an optional subsystem that fails to assemble only warns and leaves an actionable hint on the panel, while the core panel and local collection stay usable.
- `src/settings.ts`: data-directory contract and legacy merge; `src/service.ts` / `src/collector.ts` / `src/collect.ts`: scope checks, collection (including the fetch address policy), import, deduplication and scheduling.
- `src/tools.ts`: collection/analysis tools; `src/analysis.ts` / `src/report.ts`: hotspot and trend computation, AI/rule reports; `src/analysis-*.ts`: AI-FDE and consulting analysis.
- `src/intel/`: ecommerce intel; `src/prospect/`: prospect mining; `src/asset/`, `src/scorecard/`: asset research and scorecards; `src/corpus/`: shared-layer contribution and sync; `src/marketing/`: official platform data tools.
- `src/bigdata/`: shards (Registry/Manifest, shard database, engine, MCP surface); `src/p2p/`: P2P public service (`awbotdshP2P`).
- `src/daily/`: daily workbench (tender, bid, Word, PPT, Excel, local/cloud tables plus the `code/`, `mindmap/`, `flowchart/`, `prototype/` sub-cards); `src/meeting/`: invite-only meeting service and guest routes.
- `src/world/`: world session and routes; `src/appcenter/`: app-center sources, signature, install, cache and routes; `src/apps/`: app runtime and room tickets; `src/core/`: ecosystem migration, reciprocity, tickets and task bridge.
- `src/knowledge/`: merged knowledge base; `src/mail/`: AI mailbox; `src/awb-marketing/`: merged marketing tools; `src/assets-*.ts` and `src/assets/`: legacy cloud ledger, migration and seeding records.
- `src/routes.ts`: `/intelligent-work` panel and `/api/intelligent-work/*` routes; `panel/`: build-free local panel (HTML/CSS/JS, bilingual copy); `src/client/`: sidebar panels, settings card and knowledge/mail/asset panel entries; `src/api.ts`: the public contract.
- Tool and endpoint shapes are owned by each `tools.ts`, `routes.ts`, `src/contracts.generated.ts` and `src/api.ts`; this file does not restate them. The world client UI rules live in `docs/UI-SPEC-CLIENT.md`.

## License

MIT

## Model Experience

### Tools and skill registration

#### What the model sees

Domain-prefixed tool declarations, each with bilingual descriptions, parameter docs and bounded results; runtime skills give their bodies only when invoked. Tool names, counts and per-domain membership are defined by the registration code in `src/tools.ts`, `src/**/tools.ts` and `src/knowledge/index.ts`; skill bodies live in `src/skill.ts` and `src/awb-marketing/skill.ts`. World actions exposed through `/api/awbotdsh/small-world` are HTTP calls made by the client, not model tools. App install/uninstall, P2P status and meeting controls are UI actions rather than model tools; only an explicit tool call appends to the transcript.

#### Token effect

Read-only status/list/search tools stay resident (status and lists, asset research and scorecards, knowledge search and reading, local security analysis, persona listing). Write, generation, platform and network tools declare `deferLoading`, so they are not in the first declaration list and load on first use. Results are bounded: report bodies cap at 12,000 characters with an explicit truncation marker, listings are capped by item count, fetched bodies are truncated by byte limit, and stored rows, shards and reports never enter the context automatically. Skill bodies count only when invoked.

#### KV Cache effect

Apart from deferred-tool activation, tool declarations stay stable for one plugin version, so routine collection and analysis do not rewrite the prompt prefix. Models that support native tool additions append a first-use deferred tool after the cached history; models without that capability rewrite the whole declaration list on the next request and therefore start a new cache prefix. Switching the model or provider also starts a new cache prefix.

### Knowledge recall and persona prompt sections

#### What the model sees

With automatic recall enabled, the system prompt gains a reference block wrapped in `<kb-recall>` (per-item id prefix, type, update date, verification state and summary, with a hint that `knowledge_read` fetches details); selecting a persona for the current session adds a section that keeps that identity, tone and boundaries. Both sections are supplied through the host `systemPrompt`.

#### Token effect

Both are conditional contributions: no hit or no selected persona produces no text. Recall injects with an 800-character budget, at most 5 entries and a 0.65 threshold by default; budget and count are adjustable in settings (200–2000 characters, 1–8 entries), and entries over budget are dropped rather than truncated. Persona text counts at the user-entered length.

#### KV Cache effect

Section text is replaced append-only: recall follows the current message and retrieval results, so only its section is rewritten; a persona stays fixed within a session and changes only when the session or persona changes. Tool declarations and skill bodies are unaffected by these two sections.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Room and live networking are not exposed yet: the room protocol and transport abstraction are implemented and tested, but no `/room/*` route or WebSocket server is wired. Live viewer relay and SFrame are not implemented; viewers consume the host directly. G2 native sandbox (`utilityProcess`) is not implemented, so community apps stay at G1.
- Meeting rooms require P2P to be enabled for the local identity and are memory-only: a restart ends the meeting, invite codes last 24 hours, signaling messages expire after about a minute and no meeting, media or chat content is persisted. STUN/TURN is operator-supplied and passed to guests verbatim; without it, only LAN/IPv6 direct connections work. Guest joins depend on the host being reachable from the guest machine.
- The app center ships no official default source; the administrator must add a repository. Only GitHub releases can be added, and the develop tab never publishes apps.
- Pet and task-bridge modules are merged, but the pet bridge is not started in `src/index.ts`; the task bridge degrades when the host has no `schedule` service.
- Web collection depends on a usable host `ctx.web` search or fetch provider; login walls and unknown page structures fail with an actionable message, and the plugin never bypasses authentication. Scheduled collection runs only while the DSH client process is alive and missed runs are not backfilled.
- The optional media API channel is billed per successful call and stays off by default; a charged failure is reported as-is with no silent fallback to web search.
- Hotspot grouping is keyword-based (union-find), not vector clustering, so one broad keyword can merge unrelated items; color analysis accepts hex values and common color names and does not extract dominant colors from images.
- The local JSON store rolls off the oldest rows past its content, product, run and report limits; there is no cross-device sync and the panel lists the latest rows per query without virtualization.
- The SSRF policy is address-literal only: it checks the URL about to be fetched, resolves no DNS itself and does not follow redirects, so a public hostname that resolves or redirects to a private address is not caught locally. POSIX file modes are advisory on Windows even though every state file is created 0600.
- The coding card needs a desktop client with `ctx.shell`; the web shell shows it read-only. It never deploys or runs in the cloud, built-in templates cover only a static page, a Node HTTP server, a Python CLI and a WeChat mini-program, Git support is read-only status/diff plus `git init`, and iOS is not supported. Toolchain installation belongs to the environment monitor and, without `awbotdsh-api-link`, the card stays read-only. WeChat capture and browser screenshots need a logged-in DevTools with its service port and a locally detected Chrome/Chromium.
- Tender search inherits page and provider limits; cloud data tables reuse the knowledge-base platform session and fail with a re-login prompt when it expires; bid and deck generation run chapter/page by chapter through the host model, and the Word/PPTX exports are minimal native packages rather than styled templates.
- Mind maps, flowcharts and prototypes are separate local document types; PNG/JPG/PDF export needs the optional `sharp` rasterizer (PDF is an image PDF), prototype `.rp` import is one-way with best-effort handling of masters, repeaters, adaptive views and non-rectangular vectors, and recursive deletion by the model is forbidden.
- P2P shards follow Origin protocol v1; a signature mismatch fails closed. Seeding is an obligation, not a toggle: joining members may lower quotas but not stop serving, and leaving is an explicit exit. Local shard files are readable by the OS user, and the watermark ledger provides traceability, not prevention. Direct peer transfer depends on Origin placement hints and otherwise uses Origin pieces and relay.
- The knowledge base indexes a user-chosen directory, prefers `node:sqlite` and falls back to bundled `sql.js`; recall is full-text ranked rather than semantic, online search and knowledge-center sync need a connected platform account, and P2P knowledge-pack download needs the P2P service online. Security analysis actions that need external executables require those tools on the machine.
- The AI mailbox stores headers, not bodies, so body text is not searchable; auto-reply stays off by default and is bounded by the daily cap, per-sender cooldown and no-reply/mailing-list/bulk exclusions. Digital assets depend on `awbotdsh-api-link` for panel reads/writes, cloud source choice and P2P download. The merged marketing tools keep their own contract under `$DSH_HOME/awbotdsh-ecosystem/marketing` and report their own preconditions instead of degrading silently.
