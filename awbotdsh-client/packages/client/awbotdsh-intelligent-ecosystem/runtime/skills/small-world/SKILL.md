---
name: small-world
description: Operate the AWBotDSH local-first Small World plugin through its fixed stdio MCP tools, including pairing, lifecycle, IPv6 structured repair and backups.
---

# AWBotDSH 小世界 / Small World

## Data and privacy

- Business data lives only in the user's local SQLite database and file directory. AIworkin stores device identity, discovery, encrypted signaling mailbox and media leases, never content copies.
- Never ask for or print device tokens, backup passwords, chat text or ticket fragments. Pairing returns a token only on the loopback control endpoint; the MCP tool must redact it and report `tokenStored`.
- Web pages are read-only for media: never call `getUserMedia` in a browser, never pretend camera or Electron capability exists.

## Workflow

1. Run `small_world.status`. Report actual capabilities and the top-level-menu integration notice.
2. For pairing, ask the user for the six-digit code and device name, then run `small_world.pair`. Do not invent success if the platform rejects it.
3. Diagnose IPv6 before `small_world.open`. Only `2000::/3` global unicast addresses (excluding documentation space) may be used.
4. IPv6 repair must follow inspect → preview → exact user confirmation → apply → rollback on failure. Tools never execute arbitrary shell. Windows commands are previews only until a host structured-action adapter confirms execution. Do not bypass UAC.
5. `small_world.open` starts a public IPv6 HTTP service and a separate random-token loopback control API. `small_world.close` stops the Small World only.
6. Backup and restore require explicit user confirmation and a password of at least 10 characters. Inspect restore first, then confirm the world ID and file count.
7. CALL, MEETING, LIVE, WATCH and RELAY are globally mutually exclusive per platform user. Media tools fail honestly when the real host media adapter or platform lease is unavailable.
8. Use `small_world.content.create/update`, `small_world.asset.import`, `small_world.channel.manage` and `small_world.chat.list` for local owner data. These tools write only the local SQLite database and file store; never claim the platform received content.
9. Use `small_world.live.start/stop`, `small_world.call.start` or `small_world.meeting.start` for client media. A mode-specific stop tool refuses to stop a different active mode.
10. `small_world.source.export` creates a new source directory outside the plugin tree. Confirm the destination first; existing destinations, symbolic links, credentials, keys, data, backups, logs and dependencies are not copied.

## Local management boundaries

- `asset.import` accepts an authorized local regular-file path, not a remote URL. Attaching the same file to one content record twice is rejected without increasing its reference count.
- `chat.list` returns locally stored thread metadata and at most the latest 200 messages for one thread. An empty result does not prove that another device has no messages.
- Content visibility inherits the world access gate. Non-public content is available only to a valid ticketed visitor session.
- Media aliases still require a real host adapter and platform lease; tool availability is not evidence that camera, microphone or WebRTC execution succeeded.

## Media boundary

The AWBotDSH renderer or a confirmed host media bridge initiates real 1v1/1vN/live sessions. Browser viewers create recvonly connections and consume encrypted mailbox signaling. Bandwidth comes only from measured WebRTC samples: U = measured × 0.6, K = clamp(floor(0.6U/bitrate), 1, 8); forwarding is at most 4 children, 3 layers and 32 relay nodes. Tools expose topology metadata only.

## Source safety

Source upgrades preserve modified files and create `.user-*` conflict backups. Never overwrite the SQLite database, keys, logs, backups or user files during a source update. On any tool error, state what failed and what was not executed.
