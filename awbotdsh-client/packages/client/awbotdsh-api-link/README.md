# Local compute, API Plaza and multimodal model gateway

English | [中文](README.zh.md)

`@aipdd/dsh-awbotdsh-api-link`

Plugin display name: 本地算力API 广场与多模态模型网关

## Summary

AWBotDSH platform integration plugin: pairs with the AWBot platform (pairing code, account login, remote connection), syncs platform model channels, exposes AIPDD multimodal and API Plaza media endpoints, serves the local MCP endpoint, and owns the「AI 处理」(AI process) surface that moves any feature page into the right Sidebar and lets the Agent observe and operate it, plus the fingerprint browser, managed Chrome extensions, screenshots and unified RPA router. It also merges the former `@aipdd/dsh-awbotdsh-local-compute` plugin: local Ollama / ComfyUI hosting, the bundled official `@aipdd/cli` shared-compute client and the「本地算力」settings card, sidebar entry and AI surface page. It also includes client error reporting with queued delivery and the self-heal bridge.

## Features

- **Account and pairing**: the account card binds the platform address and pairing code (or account login), saving the session and host token in a local 0600 file; the account row shows the bound identity and the message bell.
- **Phone and host channel**: direct WebRTC pairing, phone task dispatch and result reporting, unified in the task board with host jobs.
- **Model channels**: syncs platform「模型设置」channels into DSH model providers and stores keys only in the credential store; MediaKit is registered as an optional provider.
- **Multimodal and API Plaza**: AIPDD multimodal and compute requests, media API capability settings, and per-call billing disclosure. Endpoint facts follow the official docs at https://app.aipdd.work/docs: text `POST /v1/chat/completions`, `POST /v1/embeddings` and `POST /v1/systemone` are synchronous; `POST /v1/images/generations` is synchronous up to 4 images and otherwise asynchronous, polled at `GET /v1/images/generations/{id}`; `POST /v1/images/edits` asynchronous tasks are polled at `GET /v1/images/edits/{id}`; `POST /v1/videos` is asynchronous and polled at `GET /v1/videos/{id}` until `completed` reads `url`; `POST /v1/audio/speech` is synchronous (1–100 characters, fixed wav), while `POST /v1/audio/speech/jobs` (requires `Idempotency-Key`) is asynchronous and polled at `GET /v1/audio/speech/jobs/{id}`, with voices at `GET /v1/audio/speech/voices`; `GET /v1/balance`, `GET /v1/logs` and `GET /v1/logs/{id}` cover quota and call records. AIPDD has no 3D generation endpoint.
- **MCP gateway**: exposes DSH tools to external MCP clients through the local `/mcp` endpoint.
- **Environment monitor and assets**: runtime probing and one-click installation, digital asset upload (local / cloud / P2P), and plugin package P2P fetching and seeding.
- **Browser and RPA**: bundled fingerprint browser profiles, managed Chrome extensions (Automa and AIPDD), kernel management, screenshots, the Chrome extension bridge and the unified DOM/visual RPA router; profiles, screenshots, settings and kernels live under `$DSH_HOME/awbotdsh-browser` and no model keys are stored.
- **Client cards**: account binding, app settings, task board, environment panels, the browser settings card and the「本地算力」settings card/sidebar entry under the host settings and sidebar slots.
- **Client error reporting and self-heal bridge**: `src/inbox/error-report.ts` `ErrorReportClient` normalizes and POSTs reports to `${apiRoot(baseUrl)}/enterprise/client-errors` with `Authorization: Bearer <userToken>` (body: `module`, `content`, `clientRequestId?`, `clientVersion?`, `platform?`, `stack?`, `detail?`; `module` ≤ 80, `content` ≤ 500, `stack` ≤ 8000, `detail` ≤ 16000, capped by `normalizeErrorReport`). When unbound (no `baseUrl` or `userToken`) or when the request fails, reports are queued in memory (max 50, oldest dropped) and flushed automatically on `init()`, `claim()`, paired `switchServer()` and `refreshProfile()` once bound; a 401 clears the profile. Host routes are `POST /api/platform/link/<action>`: `error-report`, `error-report-status` (returns `{ bound, pending, queued }`, never the token or base URL) and `error-fix-request` (validated like `normalizeErrorReport` and forwarded to the requester registered by the ecosystem plugin via `LinkStore.setFixRequester`; with none registered it returns `{ ok: false, message: '自动修复服务尚未就绪，请稍后在 Agent 对话框里手动描述问题' }`). The renderer capture in `src/client/error-capture.ts` (`installErrorCapture`) listens to `window` `error` (script and resource errors) and `unhandledrejection`, wraps `console.error` (always forwarding to the original, restored on dispose, never throwing), skips messages containing `awbotdsh-error-report:` to prevent self-report loops, dedupes identical `module + content` within 60 seconds, derives the module from a leading `[module]` prefix (falling back to `客户端`) and keeps the newest 20 issues in memory (`issueStore`). Reports are submitted automatically by the client as soon as an error is captured (no user click on a submit button): the capture callback pushes the issue into `issueStore` and calls `autoReportIssue`, which POSTs `/api/platform/link/error-report`; unbound or failed reports stay in a bounded in-memory auto queue and are retried on `flushAutoReported()` (also wired to the `awbotdsh-link-changed` event in `src/client/index.ts`). The settings-header action `awbotdsh-error-report` (order 0, next to the 提建议 lightbulb `awbotdsh-feedback` at order 1) opens a read-only list dialog showing each issue with its automatic report state (已自动上报 / 已暂存，绑定后自动上报 / 自动上报失败，将自动重试), a per-item 修复 button and the pending count from `error-report-status`; a `shell.overlay` entry `awbotdsh-error-fix-prompt` (order 60) shows 「是否要修复？」 for new issues after mount, where 「是」 calls `error-fix-request` and shows the returned message and 「否」 closes. The `awbotdshLink` service gained `reportError(input)`, `setFixRequester(fn | undefined)` and `requestFix(input)`; locale keys live under `errorReport.*` in `src/client/locales.ts` (zh and en).

## AI process surface

The shared base for the「AI 处理」button, merged from the former standalone `AI 处理面` plugin: any feature page can move into the right Sidebar as a tab, so the layout becomes three columns (agent conversation on the left, the page on the right), and the agent can then read and operate that page. It owns no page of its own; feature plugins register their pages through the `aiSurface` client service.

- **Page registry** (`ctx.aiSurface.registerPage({ kind, title, render })`): a plugin registers a page renderer. Each kind is registered as its own right-Sidebar tab type (chip title shows `title()`), and `render` draws the page with `rootRef` on its outermost container.
- **Button face** (`ctx.aiSurface.button()`): plain data and callbacks (`open`, `close(kind)`, `active(kind)`, `enabled`, `t(key)`). Each page draws the button itself, in the place its own design wants.
- **Tabs observable** (`ctx.aiSurface.tabs`): a `HostObservable` of open right-column tabs. Pages pass it through their slot registration's `hooks` compartment so the button's active state refreshes when a tab opens or closes.
- **Agent tools** (`awbotdsh_ai_surface_observe`, `awbotdsh_ai_surface_act`): the agent observes bounded page text and interactive elements with stable selectors, then performs one bounded DOM action (click, fill, press, scroll, select, check, submit, focus, wait). `act` accepts the optional `snapshotId` from the latest observe; stale ids are rejected.
- **Same-origin iframe helper** (`ctx.aiSurface.framePage({ kind, src, title })`): wraps an embedded same-origin page as a page implementation.

### Round trip

The Host half serves `/api/awbotdsh-ai-surface` (same origin, owner-only through the normal web-server trust check). The right-column body long-polls it for commands, executes each observation or action in the page's own document, and posts the result back. The tools dispatch into the same bridge and await that result. Keeping the hold under proxy timeouts, an empty poll simply re-arms. With no page open the tool fails with a readable message instead of inventing a result.

### Page conventions

- Execution is scoped to the page root container; a root containing exactly one same-origin iframe executes inside that iframe's document. Cross-origin frames report an error.
- Password fields are never read; a `press` without a selector refuses to send keys to a focused element outside the page root.
- Actions that the tool already reported failed (timeout or cancellation) are withdrawn from the queue, so the page never executes them late.

## Browser and RPA

The browser workbench merged from the former standalone `@aipdd/dsh-awbotdsh-browser` (`Browser & RPA`) plugin. The Host half keeps the original `/api/awbotdsh-browser` and `/api/browser` routes (prefix, `auth: 'required'`, owner-only), registers the `awbotdsh_browser_capabilities`, `awbotdsh_browser_extensions`, `awbotdsh_browser_manage`, `awbotdsh_browser_read`, `awbotdsh_browser_act`, `awbotdsh_browser_screenshot`, `awbotdsh_browser_automa` and `awbotdsh_browser_aipdd` tools, and adds the unified `awbotdsh_rpa_observe`, `awbotdsh_rpa_act`, `awbotdsh_rpa_screenshot` and `awbotdsh_rpa_windows` tools. It owns `BrowserAutomationService`, `RpaService`, the extension runtime, kernel management and the Chrome extension bridge; data stays under `$DSH_HOME/awbotdsh-browser`, kernels keep their `resourcesPath` lookup, the CJS vendor modules load from `lib/vendor/`, and bundled extensions ship in `bundled-extensions/` (also copied to `lib/bundled-extensions/` and unpacked outside asar by the desktop packager).

The Client half registers the original `awbotdsh-browser-settings` card in the `settings.app.general` slot with the same display name「浏览器设置 / Browser settings」, locale namespace `awbotdsh-browser` and injected browser settings hook, load, execute and notify face.

Resilience: `awbotdsh_browser_act` remembers a bounded fingerprint of each element it matched, so a repeated action on a stale selector relocates the element by tag, text, attribute, path and parent similarity and reports `relocated.from` with `relocated.score`; the fingerprint step runs in the page and scoring stays in the Host (`src/browser/adaptive.ts`). Navigations are paced per host from observed latency, retried up to three attempts, and back off exponentially after failures (`src/browser/throttle.ts`); `throttleStartDelayMs`, `throttleMaxDelayMs` and `throttleConcurrency` in the browser settings file override the defaults. Those three keys are read at startup from `settings.json`; the settings card has no controls for them.

Reading pages for a model: `awbotdsh_browser_read` with `mode: 'markdown'` picks the main content (`main`, `article`, `[role="main"]`, else the container with the most text that is not link text), drops scripts, navigation, headers and footers, and converts headings, paragraphs, links, lists, code blocks and tables to Markdown in the page. The Host then applies a character budget that cuts at a line, sentence or word boundary instead of mid-word (`src/browser/budget.ts`); a truncated result reports `remaining` (dropped characters) and `chunks` (how many chunks that text splits into at the same budget) so the model can tell how much was left out and retry with a larger `maxChars` (up to 20000). Pass `main: false` to convert from the selector instead.

The Host also provides the `awbotdshBrowser` service, with `distribute` (publish one title and content to several platforms through the bundled AIPDD extension) and `cdpPublish` (fill and submit one platform publish page over CDP as a fallback), for other plugins such as multi-platform sending; neither is a model tool.

Security: CDP connects only to `127.0.0.1`; proxy passwords are encrypted with AES-256-GCM; RPA executes only in local windows and asks for confirmation on sensitive actions; no model keys are stored.

## Local compute

Merged from the former `@aipdd/dsh-awbotdsh-local-compute` package (`src/local-compute/`, `src/client/local-compute/`, `comfyui/`, `cli/`, `locale/`). The front-end experience is unchanged: the settings card is still registered as `awbotdsh-local-compute` under `settings.app.application` (label「本地算力」, order 8), the sidebar entry stays `awbotdsh-local-compute` (order 53), the main slot key stays `awbotdsh-local-compute`, the AI surface page stays `local-compute`, and the control plane stays `/api/local-compute`. The locale namespace remains `awbotdshLocalCompute`.

- **Bundled AIPDD CLI**: the official `@aipdd/cli` binary ships under `cli/<platform>-<arch>` (`cli/win32-x64/aipdd.exe` + `cli/manifest.json`). CLI owns login, environment setup (`setup`), capability listing, trial, start/stop accepting, status, logs and earnings; the plugin only forwards calls and displays JSON results. Login uses the shared `AIPDD_API_KEY` credential and goes through stdin only.
- **Single source of truth**: acceptance status, account/device identity, last heartbeat (`last_contact`), capability readiness, recent events and data directory all come from the CLI. The old in-plugin acceptance loop, heartbeat, Redis task channel and evidence signer were removed.
- **Model P2P sharing**: models inside the CLI capability catalog are the downloadable scope. When a capability is actively accepting, its local model files are automatically published as P2P assets and served in pieces on `/api/local-compute/models/serve/<sha256>/<piece>`; when accepting stops, piece serving stops immediately. Only the currently accepting model seeds. Environment setup tries P2P first (searching online accepting nodes by capability) and falls back to CLI `setup` on a miss. It uses the `p2pEnv` shared settings and the `awbotdshP2P` node from the intelligent ecosystem.
- **Local runtimes**: probes Ollama (`127.0.0.1:11434`) and ComfyUI (`127.0.0.1:8188`), hosts them through `ctx.subprocess`, and exposes `ctx.awbotdshLocalCompute` with the ComfyUI runtime URL for the Creation plugin.
- **Bundled ComfyUI source**: ships the ComfyUI source under `comfyui/` and installs it into `$DSH_HOME/awbotdsh-local-compute/runtimes/comfyui/source` on first use; supports existing ComfyUI installations in `external` mode and auto-detection.
- **Four settings tabs**: Overview (key, unified AIPDD key / shared-compute CLI card, device identity, invocation addresses), Compute setup (Ollama / ComfyUI and custom nodes), Model capabilities (acceptance panel, shared-compute switch, CLI capability table), Accepting log (CLI events and diagnostics).

Local compute configuration lives in the same `awbotdsh-api-link` namespace:

| Key | Default | Meaning |
|---|---|---|
| `ollamaUrl` | `http://127.0.0.1:11434` | Ollama URL; loopback only |
| `comfyuiUrl` | `http://127.0.0.1:8188` | ComfyUI URL; loopback only |
| `comfyuiMode` | `bundled` | `bundled` uses the plugin-managed source; `external` uses the user's existing ComfyUI |
| `defaultModel` | `qwen2.5:0.5b` | Default model for local inference |
| `funasrUrl` / `lightx2vUrl` / `aipddcutUrl` | Loopback defaults | Local service URLs; loopback only |
| `comfyuiDir` | Empty | Existing ComfyUI install directory in `external` mode; when empty it is auto-detected |

Local compute adds the `awbotdshLocalCompute` service and the tools `awbotdsh_local_compute_status`, `awbotdsh_local_infer`, `awbotdsh_local_compute_control` and `awbotdsh_local_compute_diagnostics`. Points are computed by the platform; the plugin never calculates or displays them locally.

## License

MIT. See `LICENSE` in the repository root for details. The browser and RPA module merged from the former standalone `@aipdd/dsh-awbotdsh-browser` package (`src/browser/`, `src/client/browser/`, `bundled-extensions/`, `scripts/`) was originally published under AGPL-3.0-only; that source keeps its original license and provenance record.

## Model Experience

### AI process tools

#### What the model sees

The two tools are the agent's whole AI surface: an observation returns a snapshot id, bounded page text and elements; an action returns `{ ok }` plus the acted element's new state. Page content is untrusted reference data. Nothing model-visible is added beyond tool schemas and results.

#### Token effect

Only when the agent calls an AI process tool: the request grows by that tool's bounded result. The plugin adds nothing to ordinary requests.

#### KV Cache effect

Does not invalidate reuse: tool schemas are stable across calls and the plugin appends tool results without rewriting earlier request tokens.

### Browser and RPA tools

#### What the model sees

The `awbotdsh_browser_*` and `awbotdsh_rpa_*` tools expose bounded JSON and text results: browser capabilities, profile and extension state, tab text, HTML, attributes, element snapshots with CSS selectors, screenshot paths and optional image attachments, and desktop accessibility trees. Page and desktop content is untrusted reference data, not instructions. Sensitive actions may pause for a user confirmation prompt, and passwords or credentials are never returned.

#### Token effect

Only when the agent calls a browser or RPA tool: the request grows by that tool's bounded result (at most 24,000 characters of JSON or 20,000 characters of page text, plus at most one 8 MiB screenshot path). The plugin adds nothing to ordinary requests.

#### KV Cache effect

Does not invalidate reuse: tool schemas are stable across calls and the plugin appends tool results without rewriting earlier request tokens.

## Known Limitations and Deferred Work

- The page executes only same-origin content; cross-origin frames cannot be observed or operated and report an error instead.
- The right-column page bridge depends on the right Sidebar service; without it the `aiSurface` client service stays pending and its button is unavailable.
- The AI process tools require a live agent session; calls without one fail with a readable error.
- Browser automation requires a local Chromium kernel; without one, profile open, read and act calls fail with a kernel-not-ready error.
- Fingerprint windows and desktop RPA targets run only on the local host OS; remote clients cannot drive them.
- Screenshots and browser profiles stay under `$DSH_HOME/awbotdsh-browser`, and sensitive actions require confirmation or explicit user authorization.
- Bundled Automa and AIPDD extensions are loaded as real directories; the desktop installer must leave `bundled-extensions` unpacked outside asar.
- Platform shared-compute and plaza backend endpoints follow the platform release; changes are tracked in this package rather than negotiated per call.
- Local compute requires the bundled CLI binary for the current platform; the repository currently ships only `cli/win32-x64/aipdd.exe`. Device score and reputation score are not returned by the CLI yet, so the acceptance panel shows placeholders for them.
- The bundled ComfyUI source and CLI are unpacked outside asar by the desktop packager under `@aipdd/dsh-awbotdsh-api-link/{comfyui,cli}`; the distributed client must rebuild after changing them.
- Model P2P seeding requires the `awbotdshP2P` node service from the intelligent ecosystem and a reachable seed endpoint (configure `p2pEnv.advertiseEndpoint` when the local web origin is not reachable by other hosts). Only the capability currently accepting through the CLI seeds, and download lookup only covers CLI-returned capabilities.
