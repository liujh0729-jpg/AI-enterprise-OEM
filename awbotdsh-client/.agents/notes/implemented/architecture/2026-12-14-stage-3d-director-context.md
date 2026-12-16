# Agent Note: The 3D director's desk is its own Stage context

Status: implemented

## Problem

Create already owns previz-adjacent work: the `white-model` canvas node imports and previews previz videos, and the image editor shows one bounded context that lives beside the canvas. But there is no place where a user builds a 3D scene (actors, props, camera), keys camera and actor motion, and renders a motion reference video.

The reference tool MONOFORM ([monoform-previs-studio](https://github.com/zjhr/monoform-previs-studio)) proves the workflow in a browser: scene assembly, a rigged figure with pose clips and per-joint offsets, multiple shots, dual-track keyframes, deterministic per-frame sampling, and MP4 export through `mediabunny`. We need the same capability inside Create so its output can feed AI video generation as a reference.

Without a declared context, the obvious shortcut is to extend the `white-model` node or the image editor. Both are wrong owners: a node is a capability declaration with config and an executor, not an editor; the image editor owns 2D documents. A scene editor with its own store, history, timeline and render pipeline is a peer of Editor, not a feature of it.

## Decision

Add **Stage** (the 3D director's desk, 「3D导演台」) as a bounded context of the Create plugin, with the same layering as every other context: `domain → application → ports → adapters`, UI consuming `contract` only.

- `StageDocument` is the aggregate: a portable JSON document stored per stage under the project's `stage/` directory, versioned with `schemaVersion` and normalized at every boundary, like the existing project documents.
- Sampling is pure: `sampleCamera(track, frame)` and `sampleActor(actor, track, frame, fps)` depend only on their inputs, and the editor preview and the export loop call the same functions, so what the user sees is what is exported.
- Interpolation follows the reference semantics: `hold` holds, `linear` is raw, otherwise a smoothstep ease; angle components interpolate along the shortest arc. Interpolation belongs to the *left* keyframe of a segment.
- Actor keyframes carry the whole pose state (clip, phase, loop flag, root offset, per-joint offsets). Consecutive keys in the same motion state form one *motion segment*, and a looping clip advances its phase continuously inside that segment, so a transition like walk → nod → stand needs no per-frame baking.
- Shots are first-class: one document holds 1–30 shots, each with its own camera, actors, lighting, reference overlay and keyframes. Switching persists the live shot before loading the target; a new shot copies the scene but starts with empty keys.
- Rendering and export run as Jobs: a `stage.render` job samples frames, encodes MP4 in the browser (`mediabunny`), falls back to a PNG sequence plus host `ffmpeg` when WebCodecs is unavailable, and commits an immutable Artifact with provenance. The exported video is also registered as a white-model asset so the existing node shows it.
- An agent tool `creation_stage` plans, creates, updates and renders stages from natural language; `plan` sends the model a schema-constrained DSL and validates the result before it is stored.
- Models import through adapters: GLB/GLTF in the browser, FBX through the loader, and `.blend` only through a local Blender CLI (`blender -b file.blend --python export_gltf.py`), with an actionable error when Blender is absent.

## Alternatives considered

**Extend the `white-model` node into an editor.** Rejected: the architecture defines a node as a capability declaration with config and an executor, and its renderer reads config and artifact metadata. An editor with history, selection and a timeline would put business rules in the UI, which section 3 forbids.

**Put Stage inside Editor.** Rejected: Editor is the 2D image bounded context with its own document, layers and export. A 3D scene has a different aggregate, different ports (model importer, frame renderer, video encoder) and a different job type. Sharing one context would force unrelated contracts together.

**Render on the host only (ffmpeg + server-side 3D).** Rejected as the default: it needs a headless 3D renderer on the host, while the browser already has WebGL and WebCodecs. Host `ffmpeg` stays as the encode fallback, not the renderer.

**Reuse the React Three Fiber components from MONOFORM directly.** Rejected: the plugin's client is framework-light `createElement`, and the reference is React + R3F. We port algorithms, data shapes and interaction semantics only.

## Consequences

- The Stage export becomes a first-class reference input for Generation, and the `white-model` node gains a real producer instead of only manual imports.
- `StageDocument` becomes a new persisted format, so it carries a schema version and migrations from day one; changing it later is a persistence change.
- Browser codec support varies by device, so the ffmpeg fallback is required, not optional.
- A `.blend` import depends on an external Blender install, so that adapter must fail with a clear, actionable message rather than silently.
- The architecture document gains the Stage row and dependency edges and is bumped to v1.1; the frozen layering and naming rules apply unchanged.
