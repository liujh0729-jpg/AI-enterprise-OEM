/** Desktop welcome presentation: settings entry points; credentials stay in the settings pages. */
import { useEffect, useState } from 'react'
import type { WelcomeApi, WelcomeSection } from '../welcome-api.ts'

/**
 * Render the standalone welcome entry with localized copy.
 * @param props.api - isolated preload API; no account credentials reach the renderer.
 * @returns the entry page with fixed bottom actions.
 */
export function Welcome({ api }: { api: WelcomeApi }) {
  const { messages: m } = api
  const [pending, setPending] = useState<WelcomeSection | null>(null)
  const [failed, setFailed] = useState<WelcomeSection | null>(null)

  useEffect(() => {
    document.documentElement.lang = api.id
    document.title = m.welcomeTitle
  }, [api, m.welcomeTitle])

  const open = async (section: WelcomeSection): Promise<void> => {
    if (pending !== null) return
    setPending(section)
    setFailed(null)
    try {
      await api.openSettings(section)
    } catch (_workspaceFailed: unknown) {
      // The Host reports workspace startup failures; show the error inline and keep the entry usable for a retry.
      setFailed(section)
      setPending(null)
    }
  }

  const sectionLabel = (section: WelcomeSection): string =>
    section === 'models' ? m.welcomeApiKey : m.welcomeApiAggregation

  return <>
    <div className="titlebar" aria-hidden="true" />
    <main className="welcome" aria-labelledby="welcome-heading">
      <img className="brand" src="assets/welcome-brand.svg" alt={m.welcomeBrand} width="472" height="40" />
      <div id="tagline" className="tagline">
        <h1 id="welcome-heading"><span>{m.welcomeTaglineBefore}</span><em>{m.welcomeTaglineBrand}</em><span>{m.welcomeTaglineAfter}</span></h1>
        <p id="welcome-description">{m.welcomeDescription}</p>
        {failed !== null && (
          <div id="welcome-error" role="alert" style={{ marginTop: '12px', display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: '8px', whiteSpace: 'normal', lineHeight: '22px', fontSize: '14px' }}>
            <span>{m.welcomeContinueFailed}</span>
            <button type="button" disabled={pending !== null}
              style={{ padding: '4px 10px', border: '1px solid var(--dsw-alias-border-l2)', borderRadius: '8px', background: 'var(--dsw-alias-button-elevated-fill)', color: 'var(--dsw-alias-label-primary)', fontFamily: 'var(--dsw-font-family)', fontSize: '13px', lineHeight: '20px', cursor: pending !== null ? 'not-allowed' : 'pointer', opacity: pending !== null ? 0.4 : 1 }}
              onClick={() => { void open(failed) }}>↻ {sectionLabel(failed)}</button>
          </div>
        )}
      </div>
      <div id="entry-actions" className="actions">
        <button id="api-aggregation" className="primary" type="button" disabled={pending !== null}
          onClick={() => { void open('awbotdsh-api') }}>{m.welcomeApiAggregation}</button>
        <button id="api-key" className="secondary" type="button" disabled={pending !== null}
          onClick={() => { void open('models') }}>{m.welcomeApiKey}</button>
      </div>
    </main>
  </>
}
