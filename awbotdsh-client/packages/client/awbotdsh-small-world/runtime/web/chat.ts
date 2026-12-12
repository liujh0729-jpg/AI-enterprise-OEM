// Text chat intentionally has no standalone transport. The host encrypted mailbox
// adapter supplies send/receive; without it the UI remains disabled. Never send
// plaintext chat to the platform. This seam is also used by read-only live chat.
export function createChatTransport(adapter: { openEncryptedMailbox?(): Record<string, unknown> } | null | undefined) {
  if (!adapter?.openEncryptedMailbox) return { supported: false, reason: '宿主加密 mailbox 适配器未接入 / host encrypted mailbox adapter unavailable' }
  return { supported: true, ...adapter.openEncryptedMailbox() }
}
