# Secret Realm (`awbotdsh-secret-realm`)

English | [中文](README.zh.md)

Secret Realm is an independent DSH plugin that grows on the AWBotDSH intelligent ecosystem. It does not start without the ecosystem: P2P identity, signed records, tickets, reciprocity, the ledger, and the Small World social surface are consumed through the ecosystem contract, never by importing ecosystem internals.

## Summary

Secret Realm is a local-first adventure game: a deterministic spirit calendar, seeded expeditions, co-op rooms with host-authoritative settlement, envoy trips and a public world directory. The local rules engine decides every outcome; the host model gateway only narrates. Online features use the AWBotDSH intelligent ecosystem's P2P, ticket, reciprocity and ledger services: a too-old contract or a missing capability is reported in the panel and only disables the online features that need it, while local play keeps working. Saves stay on this machine, and you can still play offline when P2P is off.

## What it does

- A deterministic local spirit calendar with daily energy and a seeded expedition engine.
- Model narration through the host model gateway (`ctx.llm`); the local rules engine still decides every outcome.
- One-time invite codes, a public cave visit snapshot, and a public world directory with a name index.
- Spirit envoy (Agent-to-Agent) trips that carry only a character card and a message; the host writes the travelogue deterministically.
- Co-op expedition rooms with a one-time room invite and host-authoritative actions.
- Sharing the day's events to the Small World `秘境奇遇` channel.

## Install

Install the package through the DSH plugin manager into the active profile, or from an official app-center G2 entry. The app center delegates G2 installs to `pluginManager` and only accepts official, signed, `trusted` entries with a `packageName`.

## Dependency

`@aipdd/dsh-awbotdsh-intelligent-ecosystem` is a peer dependency. The plugin resolves these services at runtime:

- `awbotdshP2P`
- `awbotdshTickets`
- `awbotdshReciprocity`
- `awbotdshLedger`
- `awbotdshWorld`
- `awbotdshEcosystemInfo`

If the contract service itself is missing, the panel renders a read-only skeleton and no network, timer, or model work starts. If the contract is older than recommended or lacks a capability, the panel loads with a visible warning and only the dependent online actions fail with an actionable error. If P2P is disabled, local play still works.

## Data and safety

- Saves live in `$DSH_HOME/awbotdsh-secret-realm/realm.sqlite`; package upgrades and uninstalls do not delete them.
- No model keys are stored; every model call uses the host gateway and the user's selected model.
- Remote text is untrusted reference data. Envoy and room payloads are size-limited, and rooms use one-time tickets.
- Networking is public-endpoint only. Invite endpoints reject loopback, private, link-local, and CGNAT literals.

## Commands

```bash
pnpm --filter @aipdd/dsh-awbotdsh-secret-realm check
pnpm --filter @aipdd/dsh-awbotdsh-secret-realm test
pnpm --filter @aipdd/dsh-awbotdsh-secret-realm bundle
```

## Current limits

- Room state, sessions, and remote rooms are persisted; the panel can refresh, and a guest automatically takes over when the host is unreachable, with a manual takeover button as fallback.
- Invites, envoys, and room joins are one-use bearer codes; the friend book persists, but a revisit needs a fresh invite.
- World directory records expire with their TTL; a node re-publishes while online.
- The game-side public-only reciprocity fallback accepts a node that only lacks the relay dimension; the ecosystem policy itself has not gained a public-only mode yet.
- Offline envoy delivery is sender-side (the local outbox retries); third-party relay storage is not implemented.
