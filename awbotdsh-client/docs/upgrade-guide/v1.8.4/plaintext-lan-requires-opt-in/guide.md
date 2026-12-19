---
kind: upgrade-guide
description: "A non-loopback webserver bind without TLS now fails at activation unless allowPlaintextLan is true, and dsh web accepts --allow-plaintext-lan."
---

# Plain HTTP on a network address requires an explicit opt-in

English | [中文](guide.zh.md)

## Change

`@deepseek-ai/dsh-host-webserver` rejects a `host` outside loopback when no `tls` is configured: the listener would send every cookie and request body over the network in cleartext. Activation now throws before the socket binds, and the error names the address and the two ways out. A new `allowPlaintextLan` config field (default `false`) accepts that exposure explicitly; the startup warning stays for an allowed bind. The shipped `dsh web` command reads `--allow-plaintext-lan` into it, so `dsh web --host <lan-ip>` needs that flag unless `--tls-cert` and `--tls-key` are given. A loopback bind and a TLS listener are unaffected.

Who observes it: operators who bind a non-loopback address over plain HTTP, and compositions whose `cordis.yml` sets such a `host` without `tls`.

## Migration

1. Prefer encryption: pass `--tls-cert` and `--tls-key`, or keep the listener on loopback behind a TLS-terminating proxy.
2. To keep serving plain HTTP on one network address, add `--allow-plaintext-lan` to the `dsh web` invocation, or `allowPlaintextLan: true` to the `webserver` row's `config`.
3. Confirm: the command starts and prints the `dsh web:` URL line; without the flag it exits with the activation error naming `allowPlaintextLan`.
