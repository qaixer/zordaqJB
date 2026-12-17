import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, Send, Trash2 } from 'lucide-react'
import ConfirmDialog from './ConfirmDialog'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { formatDate, formatTime, nowIso } from '../lib/date'
import {
  CONTENT_MAX, HEADER_MAX, MODE_ORDER, NOTIFICATION_MODES, STATUS_LABELS, modeInfo, recipientCandidates, recipientStatus,
  resolveRecipientIds, summarizeRecipients, validateNotificationDraft,
} from '../lib/notifications'

const inputClass = 'min-h-11 w-full min-w-0 rounded-2xl border border-white/10 bg-ink/60 px-3.5 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-electric/70 focus:ring-2 focus:ring-electric/20'
const blankDraft = { header: '', content: '', mode: 'announcement', allStaff: false, staffIds: [] }
const statusTone = {
  unread: 'bg-white/10 text-slate-200',
  hidden: 'bg-ember/15 text-ember',
  acknowledged: 'bg-lime/15 text-lime',
  deleted: 'bg-red-400/15 text-red-200',
}

function when(value) {
  return value ? `${formatDate(value)} · ${formatTime(value)}` : '—'
}

function personName(users, id) {
  const person = users.find((item) => item.id === id)
  return person ? (person.nickname || person.full_name) : 'Unknown staff'
}

function StatusChip({ row }) {
  const status = recipientStatus(row)
  const text = status === 'acknowledged' ? `${STATUS_LABELS.acknowledged} · ${when(row.acknowledged_at)}` : status === 'deleted' ? `${STATUS_LABELS.deleted} · ${when(row.deleted_at)}` : STATUS_LABELS[status]
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-bold ${statusTone[status]}`}>{text}</span>
}

function ComposeForm({ users, onSent }) {
  const [draft, setDraft] = useState(blankDraft)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const candidates = useMemo(() => recipientCandidates(users), [users])
  const recipientCount = resolveRecipientIds(users, draft).length

  function toggle(id) {
    setDraft((current) => ({ ...current, staffIds: current.staffIds.includes(id) ? current.staffIds.filter((item) => item !== id) : [...current.staffIds, id] }))
  }

  async function submit(event) {
    event.preventDefault()
    const problem = validateNotificationDraft(draft) || (recipientCount ? '' : 'Choose at least one active recipient.')
    if (problem) { setError(problem); return }
    if (!isSupabaseConfigured) { setError('Notifications need the live database.'); return }
    setBusy(true); setError('')
    const { error: rpcError } = await supabase.rpc('send_staff_notification', {
      p_header: draft.header.trim(), p_content: draft.content.trim(), p_mode: draft.mode, p_staff_ids: draft.staffIds, p_all_staff: draft.allStaff,
    })
    setBusy(false)
    if (rpcError) { setError(rpcError.message); return }
    setDraft(blankDraft)
    onSent()
  }

  return <section className="min-w-0 rounded-[1.5rem] border border-white/10 bg-panel/80 p-4 shadow-glow sm:p-5">
    <h2 className="text-xl font-black text-white">New notification</h2>
    <p className="mt-1 text-sm text-slate-500">Shown on the recipient's main page until they hide it.</p>
    <form className="mt-5 grid gap-4" onSubmit={submit}>
      <div className="grid gap-2 text-sm font-medium text-slate-200"><span>Mode</span><div className="grid grid-cols-3 gap-2">{MODE_ORDER.map((key) => {
        const mode = NOTIFICATION_MODES[key]
        return <button key={key} type="button" onClick={() => setDraft({ ...draft, mode: key })} className={`min-h-11 rounded-2xl border px-2 text-xs font-bold sm:text-sm ${draft.mode === key ? mode.ring : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'}`}>{mode.label}</button>
      })}</div></div>
      <label className="grid gap-2 text-sm font-medium text-slate-200"><span>Header</span><input className={inputClass} maxLength={HEADER_MAX} value={draft.header} onChange={(e) => setDraft({ ...draft, header: e.target.value })} placeholder="Short title" /></label>
      <label className="grid gap-2 text-sm font-medium text-slate-200"><span>Content</span><textarea className={`${inputClass} min-h-32 py-3`} maxLength={CONTENT_MAX} value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} placeholder="Message to staff" /><span className="text-xs font-normal text-slate-500">{draft.content.length}/{CONTENT_MAX}</span></label>
      <div className="grid gap-2 text-sm font-medium text-slate-200">
        <span>Recipients</span>
        <label className="flex min-h-11 items-center gap-3 rounded-2xl border border-white/10 bg-white/5 px-3"><input type="checkbox" className="h-4 w-4" checked={draft.allStaff} onChange={(e) => setDraft({ ...draft, allStaff: e.target.checked })} /><span>All staff <span className="text-xs text-slate-500">(active staff accounts, admin not included)</span></span></label>
        <div className="grid max-h-64 gap-1 overflow-auto rounded-2xl border border-white/10 p-2 sm:grid-cols-2">{candidates.map((person) => {
          const coveredByAll = draft.allStaff && person.role === 'staff'
          return <label key={person.id} className={`flex min-h-10 items-center gap-3 rounded-xl px-2 ${coveredByAll ? 'opacity-60' : 'hover:bg-white/5'}`}><input type="checkbox" className="h-4 w-4" disabled={coveredByAll} checked={coveredByAll || draft.staffIds.includes(person.id)} onChange={() => toggle(person.id)} /><span className="min-w-0 truncate">{person.nickname || person.full_name}{person.role === 'admin' && <span className="ml-1 text-xs text-slate-500">(admin)</span>}</span></label>
        })}{!candidates.length && <div className="p-3 text-sm text-slate-500">No active staff.</div>}</div>
        <span className="text-xs font-normal text-slate-500">{recipientCount} recipient{recipientCount === 1 ? '' : 's'}</span>
      </div>
      {error && <div className="rounded-2xl border border-red-300/20 bg-red-400/10 px-4 py-3 text-sm text-red-100">{error}</div>}
      <button type="submit" disabled={busy} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-2xl bg-electric px-4 text-sm font-semibold text-ink hover:bg-white disabled:opacity-50"><Send size={16} /> {busy ? 'Sending…' : 'Send notification'}</button>
    </form>
  </section>
}

function SentItem({ item, users, onDelete }) {
  const [open, setOpen] = useState(false)
  const mode = modeInfo(item.mode)
  const recipients = [...(item.staff_notification_recipients || [])].sort((a, b) => personName(users, a.staff_id).localeCompare(personName(users, b.staff_id)))
  const counts = summarizeRecipients(recipients)
  const remaining = counts.total - counts.deleted
  return <article className={`overflow-hidden rounded-2xl border ${mode.body}`}>
    <header className={`px-3 py-2 ${mode.header}`}><div className="text-[10px] font-bold uppercase tracking-wide opacity-80">{mode.label} · {when(item.created_at)}{item.source === 'system' ? ' · System' : ''}</div><h4 className="break-words font-black">{item.header}</h4></header>
    <div className="whitespace-pre-wrap break-words px-3 py-3 text-sm text-slate-100">{item.content}</div>
    <div className="flex flex-wrap items-center gap-2 px-3 pb-3 text-xs text-slate-300">
      <span>{counts.acknowledged} Faham</span><span>· {counts.hidden} hidden</span><span>· {counts.unread} not read</span>{counts.deleted > 0 && <span>· {counts.deleted} deleted</span>}
      <button type="button" onClick={() => setOpen(!open)} className="ml-auto inline-flex min-h-9 items-center gap-1 rounded-xl px-2 font-bold text-electric hover:bg-white/5">Recipients <ChevronDown size={14} className={open ? 'rotate-180' : ''} /></button>
    </div>
    {open && <div className="grid gap-1 border-t border-white/10 bg-ink/40 p-2">
      {recipients.map((row) => <div key={row.staff_id} className="flex flex-wrap items-center gap-2 rounded-xl px-2 py-2">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-white">{personName(users, row.staff_id)}</span>
        <StatusChip row={row} />
        {!row.deleted_at && <button type="button" onClick={() => onDelete(item, row.staff_id)} className="grid h-9 w-9 place-items-center rounded-xl text-red-200 hover:bg-red-500/15" aria-label="Delete for this staff" title="Delete for this staff"><Trash2 size={15} /></button>}
      </div>)}
      {remaining > 0 && <button type="button" onClick={() => onDelete(item, null)} className="mt-1 inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-red-400/25 bg-red-500/10 px-3 text-sm font-semibold text-red-200 hover:bg-red-500/20"><Trash2 size={15} /> Delete for all recipients</button>}
    </div>}
  </article>
}

// Settings > Notifications (admin sahaja).
export default function NotificationsAdmin({ user, users, onChanged }) {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(null) // { item, staffId|null }
  const [busy, setBusy] = useState(false)

  async function load() {
    if (!isSupabaseConfigured) { setLoading(false); return }
    setLoading(true)
    const { data, error: loadError } = await supabase.from('staff_notifications').select('*, staff_notification_recipients(*)').order('created_at', { ascending: false }).limit(100)
    setLoading(false)
    if (loadError) { setError(loadError.message); return }
    setError('')
    setItems(data || [])
  }

  useEffect(() => { void load() }, [])

  async function confirmDelete() {
    if (!pending) return
    setBusy(true)
    let query = supabase.from('staff_notification_recipients').update({ deleted_at: nowIso(), deleted_by: user.id }).eq('notification_id', pending.item.id).is('deleted_at', null)
    if (pending.staffId) query = query.eq('staff_id', pending.staffId)
    const { error: deleteError } = await query
    setBusy(false)
    setPending(null)
    if (deleteError) { setError(deleteError.message); return }
    await load()
    onChanged?.()
  }

  const target = pending?.staffId ? personName(users, pending.staffId) : 'all recipients'
  return <div className="grid gap-5 lg:grid-cols-[.9fr_1.1fr]">
    <ComposeForm users={users} onSent={() => { void load(); onChanged?.() }} />
    <section className="min-w-0 rounded-[1.5rem] border border-white/10 bg-panel/80 p-4 shadow-glow sm:p-5">
      <div className="flex items-center justify-between gap-3"><div><h2 className="text-xl font-black text-white">Sent notifications</h2><p className="mt-1 text-sm text-slate-500">Status per recipient. Latest 100.</p></div><button type="button" onClick={() => void load()} className="min-h-10 rounded-xl border border-white/10 bg-white/5 px-3 text-xs font-semibold text-white hover:bg-white/10">Refresh</button></div>
      {error && <div className="mt-4 rounded-2xl border border-red-300/20 bg-red-400/10 px-4 py-3 text-sm text-red-100">{error}</div>}
      <div className="mt-4 grid gap-3">
        {items.map((item) => <SentItem key={item.id} item={item} users={users} onDelete={(row, staffId) => setPending({ item: row, staffId })} />)}
        {!loading && !items.length && <div className="rounded-2xl border border-dashed border-white/10 py-10 text-center text-sm text-slate-500">No notifications sent yet.</div>}
        {loading && <div className="py-6 text-center text-sm text-slate-500">Loading…</div>}
      </div>
    </section>
    <ConfirmDialog open={Boolean(pending)} busy={busy} title="Delete notification?" message={<>Remove “{pending?.item.header}” from the main page and inbox of <b>{target}</b>. The record stays here marked as deleted.</>} confirmLabel="Delete" onCancel={() => setPending(null)} onConfirm={confirmDelete} />
  </div>
}
