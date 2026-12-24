// @vitest-environment jsdom
/** Sign-out impact copy and explicit confirmation. */
import { cleanup, fireEvent, render, screen, act } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { SignOutDialog } from '../src/client/SignOutDialog.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.useRealTimers() })
function mount(running: boolean | 'unknown', copy: typeof en | typeof zh = en, signOut = vi.fn(async () => {})) {
  const close = vi.fn()
  render(<SignOutDialog running={running} signOut={signOut} close={close} t={key => copy[key]} />)
  return { signOut, close }
}
it.each([en, zh].flatMap(copy => ([false, true, 'unknown'] as const).map(running => ({ copy, running }))))(
  'confirms sign-out with localized task impact: $running', async ({ copy, running }) => {
    const props = mount(running, copy)
    await expect(`${screen.getByRole('dialog').textContent}\n`)
      .toMatchFileSnapshot(`./expected/sign-out-${running === 'unknown' ? 'unknown' : running ? 'running' : 'idle'}-${copy === en ? 'en' : 'zh'}.txt`)
    expect(props.signOut).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: copy.signOut })) })
    expect(props.signOut).toHaveBeenCalledOnce()
    expect(props.close).toHaveBeenCalledOnce()
  },
)
it.each(['cancel', 'close', 'escape'] as const)('dismisses with %s without signing out', (action) => {
  const props = mount(true)
  if (action === 'escape') fireEvent.keyDown(document, { key: 'Escape' })
  else fireEvent.click(screen.getByRole('button', { name: en[action] }))
  expect(props.close).toHaveBeenCalledOnce()
  expect(props.signOut).not.toHaveBeenCalled()
})
it('keeps failures open for retry and blocks dismissal during sign-out', async () => {
  const pending = Promise.withResolvers<undefined>()
  const signOut = vi.fn(() => pending.promise).mockRejectedValueOnce(new Error('offline'))
  const props = mount(true, en, signOut)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signOut })) })
  expect(screen.getByRole('alert').textContent).toBe(en.failed)
  expect(screen.queryByText('offline')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: en.detailsShow }))
  expect(screen.getByText('offline')).toBeTruthy()
  expect(props.close).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signOut })) })
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(props.close).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: en.signOut }).hasAttribute('disabled')).toBe(true)
  await act(async () => { pending.resolve(undefined) })
  expect(props.close).toHaveBeenCalledOnce()
})

it('shows the technical code and message and copies them with feedback', async () => {
  vi.useFakeTimers()
  const writeText = vi.fn(async () => {})
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  onTestFinished(() => {
    if (descriptor === undefined) Reflect.deleteProperty(navigator, 'clipboard')
    else Object.defineProperty(navigator, 'clipboard', descriptor)
  })
  const failure = Object.assign(new Error('account sign-out failed'), { code: 'account/sign-out' })
  const props = mount(true, en, vi.fn(async () => { throw failure }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signOut })) })
  expect(screen.getByRole('alert').textContent).toBe(en.failed)
  fireEvent.click(screen.getByRole('button', { name: en.detailsShow }))
  expect(screen.getByText('account/sign-out')).toBeTruthy()
  expect(screen.getByText('account sign-out failed')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.copy }))
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  expect(writeText).toHaveBeenCalledExactlyOnceWith('code: account/sign-out\nmessage: account sign-out failed')
  expect(screen.getByRole('button', { name: en.copied })).toBeTruthy()
  act(() => { vi.advanceTimersByTime(1500) })
  expect(screen.getByRole('button', { name: en.copy })).toBeTruthy()
  expect(props.close).not.toHaveBeenCalled()
})

it('offers to stop waiting after a long sign-out and does not cancel the server request', async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<void>()
  const signOut = vi.fn(() => pending.promise)
  const props = mount(true, en, signOut)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signOut })) })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: en.cancel }).disabled).toBe(true)
  expect(screen.queryByText(en.waitTimeoutNotice)).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(29_999) })
  expect(screen.queryByRole('button', { name: en.stopWaitingAndClose })).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
  expect(screen.getByText(en.waitTimeoutNotice)).toBeTruthy()
  const stop = screen.getByRole<HTMLButtonElement>('button', { name: en.stopWaitingAndClose })
  expect(stop.disabled).toBe(false)
  fireEvent.click(stop)
  expect(props.close).toHaveBeenCalledOnce()
  await act(async () => { pending.resolve(undefined) })
  expect(props.close).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('cleans up its wait timer on unmount', async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<void>()
  const props = mount(true, en, vi.fn(() => pending.promise))
  const beforeClick = vi.getTimerCount()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: en.signOut })) })
  expect(vi.getTimerCount()).toBe(beforeClick + 1)
  cleanup()
  expect(vi.getTimerCount()).toBe(beforeClick)
  expect(props.close).not.toHaveBeenCalled()
})
