import { CheckCircle2 } from 'lucide-react'
import { Badge, Button, Field, Notice, Panel, inputClass, textareaClass, wrapClass } from './ui'
import { CAUSE_LEVEL, caseFormValues } from '../../lib/diagWeb'
import { carModelName, groupCarModels } from '../../lib/carModels'

export function CaseInfo({ data, carModels, draft, setDraft, open, processing, working, onSave }) {
  const item = data.case
  const fields = (open && draft.info) || {}
  const form = { ...caseFormValues(item), ...fields }
  const set = (key) => (event) => setDraft('info', { ...fields, [key]: event.target.value })
  const disabled = !open
  const active = carModels.filter((model) => model.is_active !== false || model.id === item.car_model_id)
  const needsConfirm = open && !data.engine_confirmed
  return <Panel title="Case info" action={needsConfirm ? <Badge tone="amber">Confirm the engine</Badge> : null}>
    <form className="grid min-w-0 gap-3" onSubmit={(event) => { event.preventDefault(); onSave() }}>
      <Field label="Car model" hint="Used to search verified reference data. Changing it here does not change the job card.">
        <select disabled={disabled} value={form.car_model_id} onChange={set('car_model_id')} className={inputClass}>
          <option value="">Not selected</option>
          {groupCarModels(active, '', item.car_model_id).map((brand) => <optgroup key={brand.brand} label={brand.brand}>
            {brand.models.flatMap((model) => model.items).map((model) => <option key={model.id} value={model.id}>{model.model} {carModelName(model) === model.model ? '' : carModelName(model)}</option>)}
          </optgroup>)}
        </select>
      </Field>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Field label="Engine variant" hint="Include the size, e.g. 1.5 TGDi."><input disabled={disabled} maxLength={120} value={form.engine_variant} onChange={set('engine_variant')} placeholder="1.5 TGDi" className={inputClass} /></Field>
        <Field label="Mileage (km)"><input disabled={disabled} inputMode="numeric" value={form.mileage_km} onChange={set('mileage_km')} className={inputClass} /></Field>
      </div>
      <Field label="DTC codes"><input disabled={disabled} value={form.dtcs} onChange={set('dtcs')} placeholder="P0301, P0420" className={inputClass} /></Field>
      <Field label="Symptoms"><textarea disabled={disabled} rows={2} maxLength={2000} value={form.symptoms} onChange={set('symptoms')} className={textareaClass} /></Field>
      <Field label="When it happens"><textarea disabled={disabled} rows={2} maxLength={2000} value={form.conditions} onChange={set('conditions')} placeholder="Cold start, idle, air-cond on…" className={textareaClass} /></Field>
      {open && <Button type="submit" disabled={processing || Boolean(working)}>{needsConfirm ? 'Save and confirm engine' : 'Save case info'}</Button>}
    </form>
  </Panel>
}

export function Causes({ hypotheses }) {
  return <Panel title="Possible causes">
    <div className="grid min-w-0 gap-2">
      {!hypotheses.length && <p className="text-sm text-slate-500">No causes listed yet.</p>}
      {hypotheses.map((item) => {
        const level = CAUSE_LEVEL[item.level] || CAUSE_LEVEL.boleh_jadi
        return <div key={item.id} className="grid min-w-0 gap-1 rounded-xl bg-white/5 p-3 text-sm">
          <div className="flex min-w-0 items-start justify-between gap-2"><span className={`min-w-0 font-semibold text-white ${wrapClass}`}>{item.cause}</span><Badge tone={level.tone}>{level.label}</Badge></div>
          {item.evidence && <p className={`text-xs text-slate-400 ${wrapClass}`}>{item.evidence}</p>}
          {item.outdated && <p className="text-xs text-ember">Outdated: analyse again.</p>}
        </div>
      })}
    </div>
  </Panel>
}

export function CloseCase({ data, draft, setDraft, open, isAdmin, processing, working, onClose, onCancelCase, onVerify, onReopen }) {
  const { case: item, cause } = data
  const form = draft.close || { cause: '', fix_done: '', system: '', component: '' }
  const set = (key) => (event) => setDraft('close', { ...form, [key]: event.target.value })
  const busy = processing || Boolean(working)
  return <Panel title={open ? 'Close case' : 'Outcome'}>
    {cause && !open && <div className={`grid gap-1 text-sm text-slate-200 ${wrapClass}`}>
      <p><b className="text-white">Cause:</b> {cause.cause}</p>
      {cause.fix_done && <p><b className="text-white">Work done:</b> {cause.fix_done}</p>}
      {(cause.system || cause.component) && <p className="text-xs text-slate-400">{[cause.system, cause.component].filter(Boolean).join(' · ')}</p>}
      {cause.verified_at && <p className="flex items-center gap-1.5 text-lime"><CheckCircle2 size={15} /> Verified</p>}
    </div>}
    {open && <form className="grid min-w-0 gap-3" onSubmit={(event) => { event.preventDefault(); onClose() }}>
      <Field label="Actual cause"><textarea required rows={2} maxLength={1000} value={form.cause} onChange={set('cause')} className={textareaClass} /></Field>
      <Field label="Work done"><textarea required rows={2} maxLength={2000} value={form.fix_done} onChange={set('fix_done')} className={textareaClass} /></Field>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Field label="System (optional)"><input maxLength={100} value={form.system} onChange={set('system')} placeholder="Ignition" className={inputClass} /></Field>
        <Field label="Component (optional)"><input maxLength={100} value={form.component} onChange={set('component')} placeholder="Ignition coil" className={inputClass} /></Field>
      </div>
      <Button type="submit" disabled={busy}>Close case</Button>
      <Button variant="danger" disabled={busy} onClick={onCancelCase}>Cancel case (not a diagnosis)</Button>
    </form>}
    {!open && item.status === 'batal' && <Notice>This case was cancelled.</Notice>}
    {!open && isAdmin && <div className="mt-3 flex flex-wrap gap-2">
      {item.status === 'menunggu_semakan' && <Button disabled={busy} onClick={onVerify}>Verify cause</Button>}
      <Button variant="secondary" disabled={busy} onClick={onReopen}>Reopen case</Button>
    </div>}
  </Panel>
}
