import type { ReactNode } from 'react'
import {
  IconUserOutlineMedium,
  IconUsersOutlineMedium,
} from '@deepseek-ai/dsh-client-ui-primitives/client'

type GlyphProps = { size?: number }

function Glyph({ size = 16, children }: GlyphProps & { children: ReactNode }) {
  return <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >{children}</svg>
}

export function SocialGlyph({ size = 16 }: GlyphProps) {
  return <IconUsersOutlineMedium size={size} />
}

export function WorldGlyph({ size = 16 }: GlyphProps) {
  return <Glyph size={size}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3c2.4 2.5 3.6 5.5 3.6 9S14.4 18.5 12 21c-2.4-2.5-3.6-5.5-3.6-9S9.6 5.5 12 3Z" />
  </Glyph>
}

export function LiveGlyph({ size = 16 }: GlyphProps) {
  return <Glyph size={size}>
    <rect x="3" y="6.5" width="12.5" height="11" rx="2.5" />
    <path d="M15.5 10.4l4.1-2.3a.8.8 0 0 1 1.2.7v6.4a.8.8 0 0 1-1.2.7l-4.1-2.3" />
  </Glyph>
}

export function SupplyGlyph({ size = 16 }: GlyphProps) {
  return <Glyph size={size}>
    <path d="M3.5 7.5h11l-2.5-2.5M20.5 16.5h-11l2.5 2.5" />
    <circle cx="18" cy="7.5" r="2.6" />
    <circle cx="6" cy="16.5" r="2.6" />
  </Glyph>
}

export function ChatGlyph({ size = 16 }: GlyphProps) {
  return <Glyph size={size}>
    <path d="M20 11.5a7.5 7.5 0 0 1-11 6.7L4 20l1.6-4.8A7.5 7.5 0 1 1 20 11.5Z" />
    <path d="M8.5 11.5h7M8.5 8.5h4" />
  </Glyph>
}

export function ChannelGlyph({ size = 16 }: GlyphProps) {
  return <Glyph size={size}>
    <path d="M4 10v4a1 1 0 0 0 1 1h2.2L13 19V5L7.2 9H5a1 1 0 0 0-1 1Z" />
    <path d="M16 9.6a3.6 3.6 0 0 1 0 4.8M18.6 7.2a7 7 0 0 1 0 9.6" />
  </Glyph>
}

export function ContactsGlyph({ size = 16 }: GlyphProps) {
  return <IconUsersOutlineMedium size={size} />
}

export function BotGlyph({ size = 16 }: GlyphProps) {
  return <Glyph size={size}>
    <rect x="4" y="7.5" width="16" height="11.5" rx="3" />
    <path d="M12 7.5V4.4" />
    <circle cx="12" cy="3.1" r="1.2" />
    <path d="M2 11.5v3.5M22 11.5v3.5M9 15.5h6" />
    <circle cx="9.2" cy="11.8" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="14.8" cy="11.8" r="0.9" fill="currentColor" stroke="none" />
  </Glyph>
}

export function ProfileGlyph({ size = 16 }: GlyphProps) {
  return <IconUserOutlineMedium size={size} />
}

export function AppGlyph({ size = 16 }: GlyphProps) {
  return <Glyph size={size}>
    <rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
    <rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
    <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
    <rect x="13.5" y="13.5" width="7" height="7" rx="1.6" />
  </Glyph>
}
