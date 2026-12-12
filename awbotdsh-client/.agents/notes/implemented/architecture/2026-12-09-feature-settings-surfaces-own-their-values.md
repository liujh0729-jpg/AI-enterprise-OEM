# Agent Note: Settings surfaces stay with the feature that owns them

Status: implemented

English | [中文](2026-12-09-feature-settings-surfaces-own-their-values.zh.md)

## Problem

This note supersedes [Directory settings as one entry over per-tool owners](2026-12-08-directory-settings-consolidated-entry.md).

Two adjacent decisions had drifted apart from the rule they were built on.

The 2026-12-08 note added one 「目录设置」 card that rendered a row per tool through the `settings.app.directories` slot. It removed no owner: each row still wrote the tool's own configuration. What it added was a second entry point — the Create panel already exposed `workspaceDir`, and the card exposed it again. With two views of one value, a user who edits the card and a user who edits the panel get different feedback, and every new tool must register a row to stay visible there.

`@aipdd/dsh-awbotdsh-vectcut` showed the opposite cost. It is 13 local tools, the draft templates, and one directory field, packaged as its own plugin, so it carried a plugin identity: a bundle row, a profile pin, a market catalog entry, a settings card row, and a version line to keep in three places — for a capability whose only surface the user sees is a field inside Create and a set of tool names the model calls.

## Decision

Directories are edited where the owning feature is configured, and the consolidated card is gone.

- `awbotdsh-media` owns `vectcutDir` in its own `settings.json`, beside `workspaceDir`, and the Create panel's settings form has one field for each. No second view remains.
- `settings.app.directories` is removed from the settings slot contract, the `DirectoriesCard` and `DirectoryRow` controls are deleted, and the card's locale keys go with them. Nothing registers a directory row anymore.
- VectCut merges into `awbotdsh-media` as `src/vectcut-*.ts`; its tools, skill, and `assets/templates` ship inside Create, and `@aipdd/dsh-awbotdsh-vectcut` enters `RETIRED_BUNDLES` so an existing profile stops loading it.

The user-visible contract stays pinned: the 13 `vectcut_*` tool names, the `aipdd-vectcut` skill name, the default root `$DSH_HOME/awbotdsh-vectcut`, and the MCP bridge that still exposes only `aipdd_drama_*`. `vectcut-paths.ts` keeps its read-time validation (absolute path or empty; URLs rejected) instead of moving it into settings normalization, so a bad stored value fails where it is used.

The retired storage key is `awbotdsh-vectcut.root` (the old plugin's volatile Config field). It is not read or migrated: with no value set, which is the common case, `vectcutDir` empty resolves to the same directory the old default used, so existing drafts are found without a migration step.

## Alternatives considered

**Keep the card and drop the panel fields.** One entry point either way. Rejected because the card is the weaker owner: it must reach into each tool's config, so a tool that changes where its directory lives breaks the card, and the card cannot show the surrounding context (project counts, defaults) the tool's own settings page has.

**Mirror the value in both places with a sync.** Rejected: synchronization between two writable views is the drift the 2026-12-08 note was written to avoid, and the card had already reintroduced it for `workspaceDir`.

**Keep VectCut independent behind a shared core.** Precedent exists for two plugins sharing a core package. Rejected here because the independent half had no runtime surface of its own: no route, no service, no panel — only a settings row and tool registrations. The split cost more in manifests than it bought in isolation.

**Migrate `awbotdsh-vectcut.root` on first launch.** Rejected as unnecessary code for a rare case: a user who pointed the drafts at another disk re-picks that directory once, and the alternative adds a read of a retired plugin's config into the Create plugin's startup path.

## Consequences

Directories now have exactly one editable surface per owner, and the Create panel's settings form is the only place `workspaceDir` and `vectcutDir` appear. The deleted slot, card components and locale keys left no second view to drift, so a tool that later moves where its directory lives changes one settings form instead of a form plus a card row. VectCut kept every externally visible name (the 13 `vectcut_*` tools, the `aipdd-vectcut` skill, the `$DSH_HOME/awbotdsh-vectcut` default root, the `aipdd_drama_*`-only MCP bridge) while shedding its plugin identity: one fewer bundle row, profile pin, market entry and version line. The retired `awbotdsh-vectcut.root` key is intentionally neither read nor migrated, so a user who pointed drafts at another disk re-picks it once.
