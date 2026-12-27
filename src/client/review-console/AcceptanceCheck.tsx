import { useId, useRef, useState } from 'react'
import {
  ACCEPTANCE_TASK_MAX_LENGTH,
  type WorktreeAcceptanceCheckInput,
  type WorktreeConsoleAdapter,
  type WorktreeConsoleReviewDiffRequest,
  type WorktreeConsoleAcceptanceCheckResponse,
} from '../../console-contract.js'
import { useClientTranslator } from '../i18n.js'

export function AcceptanceCheck({ run, identity }: {
  run: NonNullable<WorktreeConsoleAdapter['acceptanceCheck']>
  identity: WorktreeConsoleReviewDiffRequest
}) {
  const t = useClientTranslator()
  const labelId = useId()
  const [task, setTask] = useState('')
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  const [result, setResult] = useState<WorktreeConsoleAcceptanceCheckResponse>()
  const [error, setError] = useState('')

  async function check(input: WorktreeAcceptanceCheckInput) {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true)
    setError('')
    setResult(undefined)
    try {
      const outcome = await run({ ...identity, check: input })
      if (!outcome.ok) setError(outcome.error.message)
      else if (outcome.value.reviewId === identity.expectedReviewId && outcome.value.revision === identity.expectedRevision) {
        setResult(outcome.value)
      } else setError(t('acceptance.error'))
    } catch {
      setError(t('acceptance.error'))
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }

  return <section className="dsh-wt-details-section dsh-wt-acceptance" aria-labelledby={labelId + '-title'}>
    <h3 id={labelId + '-title'}>{t('acceptance.title')}</h3>
    <button type="button" className="dsh-wt-button" disabled={pending} onClick={() => void check({ mode: 'local' })}>
      {t('acceptance.local')}
    </button>
    <details>
      <summary>{t('acceptance.grokOptions')}</summary>
      <label htmlFor={labelId}>{t('acceptance.task')}</label>
      <textarea id={labelId} value={task} maxLength={ACCEPTANCE_TASK_MAX_LENGTH} disabled={pending} onChange={event => setTask(event.target.value)} />
      <p className="dsh-wt-details-muted">{t('acceptance.grokHint')}</p>
      <button type="button" className="dsh-wt-button" disabled={pending || !task.trim()} onClick={() => void check({ mode: 'grok', task: task.trim() })}>
        {t('acceptance.grok')}
      </button>
    </details>
    {pending ? <p role="status">{t('acceptance.working')}</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    {result ? <div aria-live="polite">
      <p className="dsh-wt-details-muted">{t(result.mode === 'grok' ? 'acceptance.grokFiles' : 'acceptance.localFiles', { count: result.inspectedFiles })}</p>
      {result.findings.length ? <ul className="dsh-wt-details-files">{result.findings.map((finding, index) => (
        <li key={index}><div><strong>{t(`acceptance.${finding.kind}` as const)}</strong><p>{finding.message}</p>{finding.file ? <code>{finding.file}</code> : null}</div></li>
      ))}</ul> : <p>{t('acceptance.empty')}</p>}
    </div> : null}
  </section>
}
