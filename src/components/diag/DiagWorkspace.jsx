import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, RefreshCw, Stethoscope } from 'lucide-react'
import ConfirmDialog from '../ConfirmDialog'
import DiagChat from './DiagChat'
import DiagSteps from './DiagSteps'
import { CaseInfo, Causes, CloseCase } from './DiagCase'
import { Badge, Button, Notice, Panel, useDraft, wrapClass } from './ui'
import { callDiag } from '../../lib/diagApi'
import { ACTIVE_STATUSES, CASE_STATUS, OPEN_STATUSES, casePatch, discardsReferences, pendingRequest } from '../../lib/diagWeb'
import { formatDate } from '../../lib/date'
import { normalizePlateNo } from '../../lib/jobCards'

const TABS = [['chat', 'Chat'], ['tests', 'Tests'], ['case', 'Case']]

// Satu kes. Dipasang dengan key={caseId} supaya draf dan state tidak bercampur antara kes.
function CaseView({ caseId, carModels, isAdmin, onUsage }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [working, setWorking] = useState('')
  const [confirm, setConfirm] = useState(null)
  const [tab, setTab] = useState('chat')
  const [poll, setPoll] = useState(0)
  const [draft, setDraft] = useDraft(caseId)
  const sequence = useRef(0)

  const load = useCallback(async () => {
    const turn = ++sequence.current
    const next = await callDiag('get_case', { case_id: caseId })
    // Jawapan lama yang lambat sampai tidak boleh menimpa data yang lebih baru.
    if (turn === sequence.current) setData(next)
  }, [caseId])

  useEffect(() => { load().catch((e) => setError(e.message)) }, [load])

  const request = data?.request
  const processing = request?.status === 'diproses'
  useEffect(() => {
    if (!processing) return undefined
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const { request: latest } = await callDiag('get_request', { request_id: request.id })
        if (latest.status !== 'diproses') { await load(); onUsage() }
      } catch { /* rangkaian putus: cuba lagi */ }
      if (!cancelled) setPoll((value) => value + 1)
    }, 3000)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [processing, request?.id, poll, load, onUsage])

  // Bacaan yang sudah sampai ke server walaupun jawapannya hilang: buang borang supaya tidak diisi dua kali.
  useEffect(() => {
    for (const [name, value] of Object.entries(draft)) {
      if (!name.startsWith('pending:result:') || !data?.results.some((result) => result.id === value.id)) continue
      setDraft(name.slice('pending:'.length), undefined)
      setDraft(name, undefined)
    }
  }, [data, draft])

  async function act(name, work) {
    setWorking(name)
    setError('')
    let ok = false
    try {
      await work()
      ok = true
    } catch (e) {
      setError(e.message)
    }
    try { await load() } catch (e) { if (ok) setError(e.message) }
    setWorking('')
    return ok
  }

  // Permintaan yang mengunci kes: id dikekalkan sehingga server memberi jawapan muktamad.
  async function send(slot, action, params) {
    // data.request?.id berubah sebaik server menerima permintaan, jadi tindakan baru selepas itu dapat id baru.
    const pending = pendingRequest(draft[`pending:${slot}`], JSON.stringify([params, data.request?.id]), () => crypto.randomUUID())
    setDraft(`pending:${slot}`, pending)
    try {
      const reply = await callDiag(action, { ...params, request_id: pending.id })
      setDraft(`pending:${slot}`, undefined)
      if (reply.request?.status === 'gagal') throw new Error(reply.request.error || 'The request failed. Try again.')
    } catch (e) {
      if (e.definitive) setDraft(`pending:${slot}`, undefined)
      throw e
    }
  }

  if (!data) {
    return error
      ? <Notice tone="red">{error} <button type="button" className="underline" onClick={() => { setError(''); load().catch((e) => setError(e.message)) }}>Retry</button></Notice>
      : <p className="text-sm text-slate-500">Loading case…</p>
  }

  const item = data.case
  const open = OPEN_STATUSES.includes(item.status)
  const status = CASE_STATUS[item.status] || CASE_STATUS.buka
  const blocked = !data.engine_confirmed ? 'Confirm the engine variant in Case info first.'
    : data.limits.messages_used >= data.limits.messages_max ? `This case has reached the limit of ${data.limits.messages_max} messages.`
      : ''

  const analyse = (noModel) => act('analyse', async () => {
    const text = (draft.chat || '').trim()
    await send('analyse', 'analyse', { case_id: caseId, text, ...(noModel ? { no_model: true } : {}) })
    setDraft('chat', undefined)
  })

  function requestAnalyse() {
    if (item.car_model_id) return analyse(false)
    setConfirm({ title: 'Analyse without a car model?', message: 'The AI cannot search your verified reference data without a car model. Select it in Case info if it is in the list.', label: 'Analyse anyway', run: () => analyse(true) })
  }

  function saveInfo() {
    const { patch, error: invalid } = casePatch(item, draft.info, data.engine_confirmed)
    if (invalid) return setError(invalid)
    if (!Object.keys(patch).length) return setDraft('info', undefined)
    const run = () => act('info', async () => {
      await callDiag('update_case', { case_id: caseId, ...patch })
      setDraft('info', undefined)
    })
    if (data.steps.length && discardsReferences(item, patch)) {
      return setConfirm({ title: 'Change model or engine?', message: 'Reference values on the existing test steps will be removed, earlier AI replies will be marked outdated, and you may need to confirm the engine again.', label: 'Change', run })
    }
    return run()
  }

  const saveResult = (stepId, form, slot) => act('result', async () => {
    const saved = data.results.filter((result) => (result.step_id || null) === stepId).map((result) => result.id)
    const pending = pendingRequest(draft[`pending:${slot}`], JSON.stringify([form, saved]), () => crypto.randomUUID())
    setDraft(`pending:${slot}`, pending)
    try {
      await callDiag('save_result', { case_id: caseId, result_id: pending.id, step_id: stepId, ...form })
    } catch (e) {
      if (e.definitive) setDraft(`pending:${slot}`, undefined)
      throw e
    }
    setDraft(`pending:${slot}`, undefined)
    setDraft(slot, undefined)
  })

  const editResult = (resultId, form, slot) => act('result', async () => {
    await callDiag('edit_result', { result_id: resultId, ...form })
    setDraft(slot, undefined)
  })

  function closeCase() {
    const form = draft.close || {}
    setConfirm({ title: 'Close this case?', message: 'The case will wait for verification. Readings can no longer be added unless it is reopened.', label: 'Close case', run: () => act('close', async () => {
      await send('close', 'close_case', { case_id: caseId, cause: form.cause, fix_done: form.fix_done, system: form.system, component: form.component })
      setDraft('close', undefined)
    }) })
  }

  function cancelCase() {
    setConfirm({ title: 'Cancel this case?', message: 'Use this only for a case opened by mistake. It is kept in the history as cancelled.', label: 'Cancel case', run: () => act('cancel', () => send('cancel', 'cancel_case', { case_id: caseId, reason: 'Dibatalkan dari app' })) })
  }

  const shared = { data, draft, setDraft, open, processing, working }
  const column = (name) => `${tab === name ? 'grid' : 'hidden'} min-w-0 content-start gap-4 lg:grid`

  return <div className="grid min-w-0 gap-3">
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-slate-400">
      <Badge tone={status.tone}>{status.label}</Badge>
      <span className={`min-w-0 ${wrapClass}`}>{[item.car_desc || 'Model not set', item.engine_variant, item.dtcs?.join(' ')].filter(Boolean).join(' · ')}</span>
      <button type="button" onClick={() => act('refresh', async () => {})} disabled={Boolean(working)} className="ml-auto inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs hover:bg-white/5"><RefreshCw size={13} /> Refresh</button>
    </div>
    {data.job_card?.customer_complaint && <p className={`text-sm text-slate-300 ${wrapClass}`}><b className="text-white">Complaint:</b> {data.job_card.customer_complaint}</p>}
    {item.channel === 'telegram' && open && <Notice>This case was opened in Telegram. Do not use Telegram and this screen for it at the same time.</Notice>}
    {error && <Notice tone="red">{error}</Notice>}
    {data.request?.status === 'gagal' && open && tab !== 'chat' && <div className="lg:hidden"><Notice tone="red">Last AI request failed: {data.request.error}</Notice></div>}
    {processing && tab !== 'chat' && <div className="lg:hidden"><Notice tone="blue">AI is working…</Notice></div>}
    {open && data.unreviewed_results > 0 && <Notice tone="blue">{data.unreviewed_results} new reading(s) not yet reviewed by the AI. Press Analyse in the chat when you are ready.</Notice>}
    <div className="sticky top-0 z-10 grid grid-cols-3 gap-2 bg-ink py-2 lg:hidden">{TABS.map(([key, label]) => <button type="button" key={key} aria-pressed={tab === key} onClick={() => setTab(key)} className={`min-h-10 rounded-xl text-sm font-bold ${tab === key ? 'bg-electric text-ink' : 'bg-white/5 text-slate-300'}`}>{label}</button>)}</div>
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
      <div className={`${column('chat')} lg:sticky lg:top-3`}>
        <DiagChat {...shared} blocked={blocked} onAnalyse={requestAnalyse} onFlag={(messageId, note) => act('flag', () => callDiag('feedback', { message_id: messageId, note }))} />
      </div>
      <div className="grid min-w-0 content-start gap-4">
        <div className={column('case')}><CaseInfo {...shared} carModels={carModels} onSave={saveInfo} /></div>
        <div className={column('tests')}>
          <DiagSteps {...shared} onSaveResult={saveResult} onEditResult={editResult}
            onSkip={(stepId, skip) => act('skip', () => callDiag('skip_step', { step_id: stepId, skip }))}
            onExplain={(stepId) => act('explain', () => send(`explain:${stepId}`, 'explain_step', { step_id: stepId }))} />
          <Causes hypotheses={data.hypotheses} />
        </div>
        <div className={column('case')}>
          <CloseCase {...shared} isAdmin={isAdmin} onClose={closeCase} onCancelCase={cancelCase}
            onVerify={() => setConfirm({ title: 'Verify this cause?', message: <span className={wrapClass}>{data.cause?.cause}</span>, label: 'Verify', run: () => act('verify', () => callDiag('verify_case', { case_id: caseId })) })}
            onReopen={() => setConfirm({ title: 'Reopen this case?', message: 'Any verification of the cause is cleared.', label: 'Reopen', run: () => act('reopen', () => callDiag('reopen_case', { case_id: caseId })) })} />
        </div>
      </div>
    </div>
    <ConfirmDialog open={Boolean(confirm)} title={confirm?.title} message={confirm?.message} confirmLabel={confirm?.label} cancelLabel="Back"
      onCancel={() => setConfirm(null)} onConfirm={() => { const { run } = confirm; setConfirm(null); run() }} />
  </div>
}

export default function DiagWorkspace({ job, carModels = [], isAdmin, onExit }) {
  const [cases, setCases] = useState(null)
  const [caseId, setCaseId] = useState(null)
  const [error, setError] = useState('')
  const [starting, setStarting] = useState(false)
  const [usage, setUsage] = useState(null)

  const loadUsage = useCallback(() => { callDiag('usage').then(setUsage).catch(() => {}) }, [])
  const loadCases = useCallback(async () => {
    const { cases: rows } = await callDiag('list_cases', { job_card_id: job.id })
    setCases(rows)
    return rows
  }, [job.id])

  useEffect(() => {
    loadUsage()
    loadCases()
      .then((rows) => setCaseId(rows.find((row) => ACTIVE_STATUSES.includes(row.status))?.id || null))
      .catch((e) => setError(e.message))
  }, [loadCases, loadUsage])

  async function start() {
    setStarting(true)
    setError('')
    try {
      const { case: item } = await callDiag('open_case', { job_card_id: job.id })
      setCaseId(item.id)
      await loadCases()
    } catch (e) {
      setError(e.message)
    }
    setStarting(false)
  }

  async function back() {
    if (!caseId) return onExit()
    setCaseId(null)
    try { await loadCases() } catch (e) { setError(e.message) }
  }

  const hasActive = cases?.some((row) => ACTIVE_STATUSES.includes(row.status))

  return <div className="fixed inset-0 z-[55] min-w-0 overflow-y-auto overflow-x-hidden bg-ink p-3 sm:p-6">
    <div className="mx-auto grid w-full min-w-0 max-w-6xl gap-4">
      <div className="flex min-w-0 items-center gap-3">
        <Button variant="secondary" onClick={back} aria-label={caseId ? 'Back to case list' : 'Back to job card'}><ArrowLeft size={16} /></Button>
        <div className="min-w-0 flex-1"><h2 className="break-words text-lg font-black text-white sm:text-xl">{normalizePlateNo(job.plate_no)} · AI diagnosis</h2>
          {usage && <p className="text-xs text-slate-500">AI cost this month: USD {usage.month_cost_usd.toFixed(2)} of USD {usage.budget_usd}</p>}</div>
        <Button variant="secondary" onClick={onExit}>Job card</Button>
      </div>
      {error && <Notice tone="red">{error}</Notice>}
      {caseId
        ? <CaseView key={caseId} caseId={caseId} carModels={carModels} isAdmin={isAdmin} onUsage={loadUsage} />
        : <Panel title="Diagnostic cases for this job card">
          {!cases && !error && <p className="text-sm text-slate-500">Loading…</p>}
          <div className="grid min-w-0 gap-2">
            {cases?.map((row) => {
              const status = CASE_STATUS[row.status] || CASE_STATUS.buka
              return <button type="button" key={row.id} onClick={() => setCaseId(row.id)} className="flex min-w-0 items-center gap-3 rounded-2xl border border-white/10 p-3 text-left hover:bg-white/5">
                <div className="min-w-0 flex-1"><div className="truncate text-sm font-semibold text-white">{row.symptoms || row.dtcs?.join(' ') || 'No symptoms recorded'}</div><div className="text-xs text-slate-500">{formatDate(row.created_at)}</div></div>
                <Badge tone={status.tone}>{status.label}</Badge><ChevronRight size={16} className="shrink-0 text-slate-500" />
              </button>
            })}
            {cases && !hasActive && (job.status === 'Collected'
              ? <p className="text-sm text-slate-500">{cases.length ? '' : 'No diagnostic cases. '}A new case needs a job card that is not Collected.</p>
              : <Button disabled={starting} onClick={start}><Stethoscope size={16} /> {starting ? 'Starting…' : 'Start diagnosis'}</Button>)}
          </div>
        </Panel>}
    </div>
  </div>
}
