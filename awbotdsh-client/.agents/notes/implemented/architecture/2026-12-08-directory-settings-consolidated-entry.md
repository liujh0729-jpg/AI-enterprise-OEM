# Agent Note: Directory settings as one entry over per-tool owners

Status: implemented

English | [中文](2026-12-08-directory-settings-consolidated-entry.zh.md)

## Problem

This note is superseded by [Settings surfaces stay with the feature that owns them](2026-12-09-feature-settings-surfaces-own-their-values.md).

Tool plugins each keep their own storage directory in their own configuration: Drama holds `workspaceDir` in its `settings.json`, VectCut holds a root under `$DSH_HOME`, and the next tool adds another. A user who wants to see or move these directories has to open each tool's panel and find the field there, and there is no single place that answers "where does this app keep my files". The obvious fix, one central settings card that stores every directory, would create a second source of truth: the tool reads its own config while the card writes a copy, and the two drift the first time either side changes.

## Decision

The App settings page carries one Directory settings card, but the card owns no directory value. It declares the `settings.app.directories` list slot and renders whatever rows are registered into it; each tool registers its own row and reads/writes its own configuration through its own inject face. The card is a consolidated entry point, and every directory keeps exactly one owner.

The mechanics that make this work:

- `settings.app.directories` is declared in the settings slot contract (`packages/client/ui-settings`), owned by the Directory settings card in `awbotdsh-api-link`, and registered into by each tool's client half.
- Drama's row reads `workspaceDir` from `/api/drama/state` and writes it through the `settings` action, the same value its panel edits.
- VectCut gained a client half; its row reads and writes the plugin's `root` Config field through `ctx.configForms`, and `root` is volatile, so a change applies to the next project or draft path without a restart. `src/paths.ts` resolves projects and drafts under that root, defaulting to `$DSH_HOME/awbotdsh-vectcut`.
- The row control is `DirectoryRow` in `ui-primitives`: a plugin cannot import another plugin's component, so a control two tools share lives there. It takes localized labels plus `read`/`write`/`pick` callbacks and stays Cordis-free.

Adding a tool to the card is one `slots.register` into `settings.app.directories`; no edit to the card or the other tools.

## Alternatives considered

**One central store for every directory.** The card would own a single directory map and tools would read it. Rejected because it duplicates each tool's existing configuration into a second file: the tool's own settings and the central map both claim to be the location, and they diverge whenever either is written directly.

**Per-tool settings only, no consolidated card.** Keep each directory in its tool's panel. Rejected because it is the status quo the request pushes against: a user cannot see or move all directories in one place, and there is no shared vocabulary for "where do my files go".

**Hard-code the Drama and VectCut rows inside the card.** Simpler for exactly two tools, but it makes the card depend on every tool and forces an edit to the card for each new one. The slot keeps the card ignorant of its rows.

## Consequences

Each directory has one writer, so no synchronization or conflict resolution is needed, and the card needs no migration when a tool changes its own storage. The cost is indirection: a new tool must ship a client half that registers a row, and the card shows nothing for a tool that has not done so. The shared `DirectoryRow` control carries the presentation, so tool rows differ only in their labels and callbacks.
