# Local compute

English | [中文](README.zh.md)

`@aipdd/dsh-awbotdsh-local-compute`

## Summary

AWBotDSH local-compute plugin: joins shared compute with your AIPDD API key, hosts local Ollama / ComfyUI, and provides one ComfyUI service for the Creation plugin.

## Features

- **Shared compute access**: the user configures only the AIPDD API key (reused from the credential store, never copied or persisted); device registration, heartbeat and task events are authenticated with it.
- **Redis task channel**: no bidirectional stream; tasks are consumed from a Redis queue and results written back. The Redis address, password and key prefix are delivered by the platform after key authentication, so the user never enters them.
- **Local runtime monitoring**: probes Ollama (`127.0.0.1:11434`), ComfyUI (`127.0.0.1:8188`), FunASR, LightX2V and VectCutAPI; a missing or stopped runtime is reported as such and its capability is unavailable.
- **Runtime hosting**: starts and stops local runtimes through the host `ctx.subprocess` service.
- **Evidence signer sidecar**: a bundled closed component tracked by environment monitoring; acceptance is blocked while it is missing or stopped. It reads raw logs, computes metrics and signs evidence in its own process, while the plugin forwards only paths and platform credentials.
- **Creation integration**: exposes the ComfyUI runtime URL as `ctx.awbotdshLocalCompute`, so the Creation plugin's ComfyUI workbench uses the same local service.
- **Acceptance state machine**: reports `accepting=true` only after the key, session and capability health are all ready; on failure it falls back to not accepting and keeps the reason.

## Points

AWcoin is the shared-compute point currency and **the platform computes the amount**. This plugin only reports truthful task and usage evidence (token counts, elapsed time). It never computes, estimates or displays points; sign in to AIPDD to view them.

## Settings

"App settings → Local compute" in the settings area:

- AIPDD API key state (masked) and its shortcut;
- Each local runtime's online state, URL and models (download progress / removal);
- The evidence signer sidecar's installation and running state;
- The shared-compute toggle and state;
- The available capabilities, port usage, storage, system log and Docker state.

## Configuration

Namespace `awbotdsh-local-compute`:

| Key | Default | Meaning |
|---|---|---|
| `ollamaUrl` | `http://127.0.0.1:11434` | Ollama URL; loopback only |
| `comfyuiUrl` | `http://127.0.0.1:8188` | ComfyUI URL; loopback only |
| `accepting` | `false` | Acceptance intent; real acceptance also needs a healthy session |
| `maxConcurrency` | `1` | Concurrent task limit (1–8) |
| `defaultModel` | `qwen2.5:0.5b` | Default model for local inference |
| `funasrUrl` / `lightx2vUrl` / `vectcutUrl` | Loopback defaults | Local service URLs; loopback only |
| `comfyuiDir` | Empty | ComfyUI install directory (used when installing custom nodes) |
| `deviceName` | `AWBotDSH Local Compute` | Device name reported to the platform |
| `sidecarExecutable` / `sidecarSha256` | Empty | Evidence signer path and expected digest; when empty the bundled compiled `sidecar/evidence-signer.cjs` is used automatically |

## License

Proprietary: distributed for download, but not open source. The source code is not public and may not be copied, modified or redistributed without written authorization. See `LICENSE`.

## Development

```sh
pnpm --filter @aipdd/dsh-awbotdsh-local-compute run check
pnpm exec vitest run --root . packages/client/awbotdsh-local-compute/tests
pnpm --filter @aipdd/dsh-awbotdsh-local-compute run bundle
```

## Model Experience

### Compute tool results

#### What the model sees

When a `local_compute` task runs, the tool result carries only the produced output and usage evidence (token counts, elapsed time). No points, prices or balances enter the request.

#### Token effect

Only when the agent calls a local-compute tool: the request grows by that tool's result. The plugin adds nothing to ordinary requests.

#### KV Cache effect

Does not invalidate reuse: the plugin appends tool results and never rewrites earlier request tokens.

## Known Limitations and Deferred Work

- The platform shared-compute API is not final; routes live in `PLATFORM_ROUTES` in `src/session/platform.ts`.
- Without Ollama / ComfyUI and the other runtimes installed, the matching capability cannot be produced; this degradation is intentional.
- Cross-platform distribution and auto-update of the closed sidecar are still to be decided; the distributed package ships only the compiled `sidecar/evidence-signer.cjs` and its manifest, never the source.
