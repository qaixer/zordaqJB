import { useState } from 'react'
import { BookOpen, HelpCircle, Pencil, Plus, SkipForward, Undo2 } from 'lucide-react'
import { Badge, Button, Notice, Panel, inputClass, textareaClass, wrapClass } from './ui'
import { RESULT_FLAG, STEP_STATUS, latestByStep } from '../../lib/diagWeb'

const EMPTY = { value: '', unit: '', flag: 'tak_pasti', note: '' }

function ResultForm({ form, onChange, onSave, onCancel, disabled }) {
  const set = (key, value) => onChange({ ...form, [key]: value })
  return <form className="grid min-w-0 gap-2 rounded-2xl border border-electric/25 bg-electric/5 p-3" onSubmit={(event) => { event.preventDefault(); onSave() }}>
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_6rem] gap-2">
      <input required autoFocus aria-label="Reading or observation" maxLength={500} value={form.value} onChange={(event) => set('value', event.target.value)} placeholder="Reading or observation" className={inputClass} />
      <input aria-label="Unit" maxLength={40} value={form.unit} onChange={(event) => set('unit', event.target.value)} placeholder="Unit" className={inputClass} />
    </div>
    <div className="grid grid-cols-3 gap-2">{Object.entries(RESULT_FLAG).map(([key, flag]) => <button type="button" key={key} aria-pressed={form.flag === key} onClick={() => set('flag', key)} className={`min-h-10 rounded-xl border px-2 text-xs font-bold ${form.flag === key ? 'border-electric bg-electric/20 text-white' : 'border-white/10 text-slate-400 hover:bg-white/5'}`}>{flag.label}</button>)}</div>
    <textarea aria-label="Note" rows={2} maxLength={1000} value={form.note} onChange={(event) => set('note', event.target.value)} placeholder="Note (optional)" className={textareaClass} />
    <div className="grid grid-cols-2 gap-2"><Button variant="secondary" onClick={onCancel}>Cancel</Button><Button type="submit" disabled={disabled}>Save reading</Button></div>
  </form>
}

function Result({ result, open, draft, setDraft, onEdit, working, processing }) {
  const slot = `edit:${result.id}`
  const form = draft[slot]
  const flag = RESULT_FLAG[result.flag] || RESULT_FLAG.tak_pasti
  if (form && open) {
    return <ResultForm form={form} disabled={Boolean(working) || processing} onChange={(value) => setDraft(slot, value)} onCancel={() => setDraft(slot, undefined)} onSave={() => onEdit(result.id, form, slot)} />
  }
  return <div className="flex min-w-0 items-start gap-2 rounded-xl bg-white/5 p-2.5 text-sm">
    <div className="min-w-0 flex-1">
      <div className={`font-semibold text-white ${wrapClass}`}>{result.value} {result.unit}</div>
      {result.note && <div className={`text-xs text-slate-400 ${wrapClass}`}>{result.note}</div>}
    </div>
    <Badge tone={flag.tone}>{flag.label}</Badge>
    {open && <button type="button" aria-label="Edit reading" onClick={() => setDraft(slot, { value: result.value || '', unit: result.unit || '', flag: result.flag || 'tak_pasti', note: result.note || '' })} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white"><Pencil size={14} /></button>}
  </div>
}

export default function DiagSteps({ data, draft, setDraft, open, processing, working, onSaveResult, onEditResult, onSkip, onExplain }) {
  const [shown, setShown] = useState({})
  const explanations = latestByStep(data.explanations)
  const resultsFor = (stepId) => data.results.filter((result) => (result.step_id || null) === stepId)
  const resultList = (stepId) => resultsFor(stepId).map((result) => <Result key={result.id} result={result} open={open} draft={draft} setDraft={setDraft} onEdit={onEditResult} working={working} processing={processing} />)
  const entry = (stepId) => {
    const slot = `result:${stepId || 'other'}`
    const form = draft[slot]
    if (!open) return null
    if (form) return <ResultForm form={form} disabled={Boolean(working)} onChange={(value) => setDraft(slot, value)} onCancel={() => setDraft(slot, undefined)} onSave={() => onSaveResult(stepId, form, slot)} />
    return <Button variant="secondary" onClick={() => setDraft(slot, EMPTY)}><Plus size={14} /> {stepId ? 'Enter reading' : 'Add another reading'}</Button>
  }
  return <Panel title="Test steps">
    <div className="grid min-w-0 gap-3">
      {!data.steps.length && <p className="text-sm text-slate-500">No test steps yet. They appear after the first analysis.</p>}
      {data.steps.map((step) => {
        const status = STEP_STATUS[step.status] || STEP_STATUS.dicadang
        const explanation = explanations[step.id]
        const reference = step.reference?.verified ? step.reference : null
        return <article key={step.id} className="grid min-w-0 gap-2 rounded-2xl border border-white/10 p-3">
          <div className="flex min-w-0 items-start justify-between gap-2"><div className={`min-w-0 text-sm font-semibold text-white ${wrapClass}`}>{step.step_no}. {step.test}</div><Badge tone={status.tone}>{status.label}</Badge></div>
          {step.purpose && <p className={`text-xs text-slate-400 ${wrapClass}`}>Purpose: {step.purpose}</p>}
          {step.expected && reference && <div className={`rounded-xl bg-lime/10 p-2.5 text-xs text-lime ${wrapClass}`}>Expected: {step.expected}
            <div className="mt-1 flex items-start gap-1.5 text-slate-400"><BookOpen size={13} className="mt-0.5 shrink-0" /><span className="min-w-0">{[reference.item, reference.value, reference.unit, reference.condition].filter(Boolean).join(' ')} · Source: {reference.source}</span></div>
          </div>}
          {resultList(step.id)}
          {entry(step.id)}
          {open && <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={processing || Boolean(working)} onClick={() => { setShown((current) => ({ ...current, [step.id]: true })); if (!explanation?.content) onExplain(step.id) }}><HelpCircle size={14} /> Explain</Button>
            {step.status === 'dicadang' && <Button variant="secondary" disabled={processing || Boolean(working)} onClick={() => onSkip(step.id, true)}><SkipForward size={14} /> Skip</Button>}
            {step.status === 'dilangkau' && <Button variant="secondary" disabled={processing || Boolean(working)} onClick={() => onSkip(step.id, false)}><Undo2 size={14} /> Restore</Button>}
          </div>}
          {explanation && (explanation.outdated
            ? <Notice>This explanation is outdated. Press Explain again.</Notice>
            : (shown[step.id] || !open) && explanation.content && <div className={`rounded-xl bg-white/5 p-3 text-sm leading-6 text-slate-200 ${wrapClass}`}>{explanation.content}</div>)}
        </article>
      })}
      {resultsFor(null).length > 0 && <div className="grid min-w-0 gap-2"><h4 className="text-xs font-bold uppercase tracking-wide text-slate-500">Other readings</h4>{resultList(null)}</div>}
      {entry(null)}
    </div>
  </Panel>
}
