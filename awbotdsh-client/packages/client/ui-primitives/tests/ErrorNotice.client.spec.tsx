// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ErrorNotice, errorDetailsOf, type ErrorNoticeLabels } from '../src/client/ErrorNotice.tsx'

const LABELS: ErrorNoticeLabels = {
  showDetails: 'Show details',
  hideDetails: 'Hide details',
  copy: 'Copy',
  copied: 'Copied',
  copyFailed: 'Copy failed',
  codeLabel: 'Code',
  messageLabel: 'Message',
}

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const writeText = vi.fn<(text: string) => Promise<void>>()
beforeEach(() => {
  vi.useFakeTimers()
  writeText.mockReset().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  if (originalClipboard === undefined) Reflect.deleteProperty(navigator, 'clipboard')
  else Object.defineProperty(navigator, 'clipboard', originalClipboard)
})

async function settleCopy(): Promise<void> {
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}

describe('errorDetailsOf', () => {
  it('keeps a stable code beside the message and normalizes non-Error reasons', () => {
    const coded = Object.assign(new Error('write failed'), { code: 'gateway/internal' })
    expect(errorDetailsOf(coded)).toEqual({ code: 'gateway/internal', message: 'write failed' })
    expect(errorDetailsOf({ code: 'session/denied', message: 'denied' })).toEqual({ code: 'session/denied', message: 'denied' })
    expect(errorDetailsOf('plain text')).toEqual({ message: 'plain text' })
    expect(errorDetailsOf(new Error(''))).toEqual({ message: 'Error' })
    expect(errorDetailsOf(42)).toEqual({ message: '42' })
  })
})

describe('ErrorNotice', () => {
  it('shows only the summary without a details control when no technical payload exists', () => {
    render(<ErrorNotice summary="Could not delete it." labels={LABELS} />)
    expect(screen.getByRole('alert').textContent).toBe('Could not delete it.')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('folds the code and message behind a toggle and expands them on request', () => {
    render(<ErrorNotice summary="Could not save." code="gateway/internal" message="write failed" labels={LABELS} />)
    const toggle = screen.getByRole('button', { name: LABELS.showDetails })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('write failed')).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByRole('button', { name: LABELS.hideDetails }).getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('gateway/internal')).toBeTruthy()
    expect(screen.getByText('write failed')).toBeTruthy()
    expect(screen.getByText(LABELS.codeLabel)).toBeTruthy()
    expect(screen.getByText(LABELS.messageLabel)).toBeTruthy()
  })

  it('copies the technical payload and resets success feedback after its window', async () => {
    const { unmount } = render(<ErrorNotice summary="Failed." code="c" message="boom" labels={LABELS} />)
    const copy = screen.getByRole('button', { name: LABELS.copy })
    fireEvent.click(copy)
    await settleCopy()
    expect(writeText).toHaveBeenCalledExactlyOnceWith('code: c\nmessage: boom')
    expect(screen.getByRole('button', { name: LABELS.copied })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1500) })
    expect(screen.getByRole('button', { name: LABELS.copy })).toBeTruthy()
    expect(vi.getTimerCount()).toBe(0)
    unmount()
  })

  it('reports a failed clipboard write and ignores completion after unmount', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'))
    const { unmount } = render(<ErrorNotice summary="Failed." message="only message" labels={LABELS} />)
    fireEvent.click(screen.getByRole('button', { name: LABELS.copy }))
    await settleCopy()
    expect(writeText).toHaveBeenCalledWith('message: only message')
    expect(screen.getByRole('button', { name: LABELS.copyFailed })).toBeTruthy()
    act(() => { vi.advanceTimersByTime(1500) })
    expect(screen.getByRole('button', { name: LABELS.copy })).toBeTruthy()

    let finish: (() => void) | undefined
    writeText.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve }))
    fireEvent.click(screen.getByRole('button', { name: LABELS.copy }))
    unmount()
    finish!()
    await settleCopy()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears a pending feedback timer on unmount', async () => {
    const { unmount } = render(<ErrorNotice summary="Failed." code="c" labels={LABELS} />)
    fireEvent.click(screen.getByRole('button', { name: LABELS.copy }))
    await settleCopy()
    expect(vi.getTimerCount()).toBe(1)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})