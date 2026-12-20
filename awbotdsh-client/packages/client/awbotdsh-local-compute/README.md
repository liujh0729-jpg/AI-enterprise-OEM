# Local compute

English | [中文](README.zh.md)

`@aipdd/dsh-awbotdsh-local-compute`

## Summary

AWBotDSH local-compute plugin: joins shared compute with your AIPDD API key, hosts local Ollama / ComfyUI, and provides one ComfyUI service for the Creation plugin.

## Features

- **Shared compute access**: the user configures only the AIPDD API key (reused from the credential store, never copied or persisted); device registration, heartbeat and task events are authenticated with it.
- **Redis task channel**: no bidirectional stream; tasks are consumed from a Redis queue and results written back. The Redis address, password and key prefix are delivered by the platform after key authentication, so the user never enters them.
- **Local runtime monitoring**: probes Ollama (`127.0.0.1:11434`), ComfyUI (`127.0.0.1:8188`), FunASR, LightX2V and VectCutAPI; a missing or stopped runtime is reported as such and its capability is unavailable.
- **Bundled ComfyUI source with versioned updates**: ships the latest ComfyUI source and copies it into the writable `$DSH_HOME/awbotdsh-local-compute/runtimes/comfyui/source` directory on first use. When the Python environment is not installed yet, the button reads Install; clicking it creates a virtual environment from the bundled source and installs PyTorch / torchvision / torchaudio plus `requirements.txt`. Once installed, the button becomes Update and is enabled only when the local version is older than the latest GitHub Release. Updates prefer GitHub directly and automatically fall back to mirror sources, while preserving `models`, `custom_nodes` and `extra_model_paths.yaml`. After installation, Start launches the managed ComfyUI service.
- **Use an existing ComfyUI**: choose Built-in ComfyUI or Use existing ComfyUI in the ComfyUI configuration section. Existing mode follows the same requirements as bundled ComfyUI: the install directory must contain `main.py`, `comfy` and its own Python (`python_embeded` / `python` / `venv`), so one click on Start always launches it. A `.lnk` shortcut alone or a directory without Python is rejected with a clear error. The plugin also auto-detects the Creation plugin configuration (`$DSH_HOME/comfyui/config.json`) and local install directories, validates the loopback service URL, and saves the configuration under the local-compute namespace. Bundled install/update buttons are hidden in this mode.
- **Runtime hosting**: starts and stops local runtimes through the host `ctx.subprocess` service.
- **Evidence signer sidecar**: a bundled closed component tracked by environment monitoring; acceptance is blocked while it is missing or stopped. It reads raw logs, computes metrics and signs evidence in its own process, while the plugin forwards only paths and platform credentials.
- **Creation integration**: exposes the ComfyUI runtime URL as `ctx.awbotdshLocalCompute`, so the Creation plugin's ComfyUI workbench uses the same local service.
- **Acceptance state machine**: reports `accepting=true` only after the key, session and capability health are all ready; on failure it falls back to not accepting and keeps the reason.
- **Bundled AIPDD shared-compute CLI**: the official `@aipdd/cli` binary ships with the plugin (compiled artifact only, resolved from `cli/<platform>-<arch>`), so users never install it separately. The Local compute panel is the single entry for sign-in (the API key goes to the CLI over stdin), capability listing, free trial, start/stop accepting, status, logs and earnings. Executing, probing and accounting stay in the CLI; this plugin only integrates and displays its JSON results and never computes points locally.

## Points

AWcoin is the shared-compute point currency and **the platform computes the amount**. This plugin only reports truthful task and usage evidence (token counts, elapsed time). It never computes, estimates or displays points; sign in to AIPDD to view them.

## Settings

"App settings → Local compute" in the settings area, organized as four tabs that follow one setup chain (see status → configure runtimes → get model capabilities → accept orders and read logs):

- **Overview**: key state (masked), evidence signer, device identity, and how local compute is called (Ollama and ComfyUI addresses with online state);
- **Compute setup**: each local runtime's online state and URL, models, ComfyUI source configuration (Built-in vs Use existing ComfyUI, service URL, install directory, auto detection and save), and custom nodes;
- **Model capabilities**: the acceptance panel, the shared-compute toggle, the capability table (ComfyUI / VectCutAPI / FunASR / LightX2V / LLM inference) and local models;
- **Accepting log**: the bundled AIPDD CLI panel (sign-in, capabilities, trial, start/stop, earnings, logs), recent tasks and machine diagnostics.

## Configuration

Namespace `awbotdsh-local-compute`:

| Key | Default | Meaning |
|---|---|---|
| `ollamaUrl` | `http://127.0.0.1:11434` | Ollama URL; loopback only |
| `comfyuiUrl` | `http://127.0.0.1:8188` | ComfyUI URL; loopback only |
| `comfyuiMode` | `bundled` | `bundled` uses the plugin-managed source; `external` uses the user's existing ComfyUI |
| `accepting` | `false` | Acceptance intent; real acceptance also needs a healthy session |
| `maxConcurrency` | `1` | Concurrent task limit (1–8) |
| `defaultModel` | `qwen2.5:0.5b` | Default model for local inference |
| `funasrUrl` / `lightx2vUrl` / `vectcutUrl` | Loopback defaults | Local service URLs; loopback only |
| `comfyuiDir` | Empty | Existing ComfyUI install directory in `external` mode; when empty it is auto-detected from the Creation plugin config |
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
- Without Ollama / ComfyUI and the other runtimes installed, the matching capability cannot be produced; this degradation is intentional. ComfyUI source is bundled and installed by default; the first environment installation downloads PyTorch and ComfyUI dependencies and requires network access and sufficient disk space. In external mode, users manage their own ComfyUI dependencies and updates.
- Cross-platform distribution and auto-update of the closed sidecar are still to be decided; the distributed package ships only the compiled `sidecar/evidence-signer.cjs` and its manifest, never the source.
