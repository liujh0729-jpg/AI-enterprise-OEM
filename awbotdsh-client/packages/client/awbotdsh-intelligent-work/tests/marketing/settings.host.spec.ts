import { describe, expect, it } from 'vitest'
import { defaultSettings, normalizeSettings } from '../../src/awb-marketing/settings.ts'

describe('marketing appearance', () => {
  it('defaults to follow and accepts only known values', () => {
    expect(defaultSettings().appearance).toBe('follow')
    expect(normalizeSettings({ appearance: 'light' }).appearance).toBe('light')
    expect(normalizeSettings({ appearance: 'dark' }).appearance).toBe('dark')
    expect(normalizeSettings({ appearance: 'purple' }).appearance).toBe('follow')
    expect(normalizeSettings({}).appearance).toBe('follow')
  })
})
