// DirectoryRow: one tool's storage directory as a settings row. Cordis-free:
// the owner supplies the localized copy and the read/write/pick callbacks.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from './client/Button.tsx'
import { Input } from './client/Input.tsx'
import css from './DirectoryRow.module.css'

/** Localized copy for a directory row. */
export interface DirectoryRowLabels {
  /** Row title, usually the tool plus what the directory holds. */
  label: string
  /** Placeholder shown when the value is empty (the default location). */
  placeholder: string
  /** Save button text. */
  save: string
  /** Reset-to-default button text. */
  reset: string
  /** Feedback after a successful write. */
  saved: string
  /** Feedback when a write fails and the error carries no message. */
  failed: string
  /** Browse button accessible name. */
  browse: string
}

/** Owner callbacks of a directory row. */
export interface DirectoryRowProps {
  labels: DirectoryRowLabels
  /** Current directory, or '' for the tool default. */
  read: () => Promise<string>
  /** Persist a directory; '' restores the default. */
  write: (path: string) => Promise<void>
  /** Open the host directory picker; resolves null when cancelled. */
  pick: () => Promise<string | null>
}

/**
 * Render a directory row: title, path input, browse, save and reset.
 * @param props - localized labels and the owner's read/write/pick callbacks.
 * @returns the row element.
 */
export function DirectoryRow({ labels, read, write, pick }: DirectoryRowProps) {
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  // Read the owner value once on mount: `read` may be a fresh closure each render.
  const readRef = useRef(read)
  readRef.current = read

  useEffect(() => {
    let live = true
    readRef.current().then((current) => { if (live) setValue(current) }).catch(() => { if (live) setValue('') })
    return () => { live = false }
  }, [])

  const save = useCallback(async (next: string): Promise<void> => {
    setBusy(true)
    setMessage('')
    try {
      await write(next)
      setValue(next)
      setMessage(labels.saved)
    } catch (error) {
      setMessage(error instanceof Error && error.message ? error.message : labels.failed)
    } finally {
      setBusy(false)
    }
  }, [write, labels.saved, labels.failed])

  const browse = useCallback(async (): Promise<void> => {
    const picked = await pick().catch(() => null)
    if (picked) setValue(picked)
  }, [pick])

  const onChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => { setValue(event.target.value) }, [])
  const onBrowse = useCallback(() => { void browse() }, [browse])
  const onSave = useCallback(() => { void save(value) }, [save, value])
  const onReset = useCallback(() => { void save('') }, [save])

  return (
    <div className={css.row}>
      <div className={css.label}>{labels.label}</div>
      <div className={css.controls}>
        <Input
          {...(css.input ? { className: css.input } : {})}
          value={value}
          placeholder={labels.placeholder}
          onChange={onChange}
        />
        <Button variant="outline" size="sm" disabled={busy} onClick={onBrowse}>
          {labels.browse}
        </Button>
        <Button variant="primary" size="sm" disabled={busy} onClick={onSave}>
          {labels.save}
        </Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={onReset}>
          {labels.reset}
        </Button>
      </div>
      {message ? <div className={css.message}>{message}</div> : null}
    </div>
  )
}
