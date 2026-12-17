import { useState } from 'react'
import { Bell, Check, Inbox, X } from 'lucide-react'
import { formatDate, formatTime } from '../lib/date'
import { MODE_ORDER, NOTIFICATION_MODES, modeInfo } from '../lib/notifications'

function when(value) {
  return value ? `${formatDate(value)} · ${formatTime(value)}` : '—'
}

function FahamButton({ item, busy, onAcknowledge }) {
  if (item.acknowledged_at) return <span className="inline-flex min-h-9 items-center gap-1 rounded-xl bg-black/20 px-3 text-xs font-bold text-white/90"><Check size={14} /> Faham · {when(item.acknowledged_at)}</span>
  return <button type="button" disabled={busy} onClick={() => onAcknowledge(item.id)} className="inline-flex min-h-9 items-center gap-1 rounded-xl bg-white px-3 text-xs font-bold text-ink hover:bg-slate-200 disabled:opacity-50"><Check size={14} /> Faham</button>
}

function useBusy() {
  const [busyId, setBusyId] = useState(null)
  async function run(id, action) {
    setBusyId(id)
    try { await action(id) } finally { setBusyId(null) }
  }
  return [busyId, run]
}

// Bell dalam header app: bilangan notifikasi yang belum Faham, buka Inbox.
export function NotificationBell({ count = 0, onOpen }) {
  const label = count ? `${count} notification${count === 1 ? '' : 's'} not acknowledged` : 'Notifications inbox'
  return <button type="button" onClick={onOpen} aria-label={label} title={label} className="relative grid h-11 w-11 shrink-0 place-items-center rounded-2xl border border-white/10 bg-white/5 text-slate-200 hover:bg-white/10">
    <Bell size={19} />
    {count > 0 && <span className="absolute -right-1 -top-1 grid min-h-5 min-w-5 place-items-center rounded-full bg-red-500 px-1 text-[11px] font-black text-white">{count > 99 ? '99+' : count}</span>}
  </button>
}

// Kad "Notifications" di main page (Today / Overview): HEADER berwarna ikut mode + CONTENT.
export function NotificationsCard({ items, onAcknowledge, onDismiss, onOpenInbox, hideWhenEmpty = false }) {
  const [busyId, run] = useBusy()
  if (hideWhenEmpty && !items.length) return null
  return <section className="min-w-0 rounded-[1.5rem] border border-white/10 bg-panel/80 p-4 shadow-glow backdrop-blur sm:p-5">
    <div className="flex items-center justify-between gap-3">
      <div><h3 className="font-bold text-white">Notifications</h3><p className="mt-1 text-xs text-slate-500">Tap Faham once you understand. X moves it to Inbox.</p></div>
      <button type="button" onClick={onOpenInbox} className="inline-flex shrink-0 items-center gap-1 text-xs font-bold text-electric hover:text-white"><Inbox size={14} /> Inbox</button>
    </div>
    <div className="mt-4 grid gap-3">
      {items.map((item) => {
        const mode = modeInfo(item.mode)
        return <article key={item.id} className={`overflow-hidden rounded-2xl border ${mode.body}`}>
          <header className={`flex items-start justify-between gap-2 px-3 py-2 ${mode.header}`}>
            <div className="min-w-0"><div className="text-[10px] font-bold uppercase tracking-wide opacity-80">{mode.label} · {when(item.created_at)}</div><h4 className="break-words font-black">{item.header}</h4></div>
            <button type="button" disabled={busyId === item.id} onClick={() => run(item.id, onDismiss)} aria-label="Hide and move to Inbox" title="Hide and move to Inbox" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-black/20 hover:bg-black/35 disabled:opacity-50"><X size={17} /></button>
          </header>
          <div className="whitespace-pre-wrap break-words px-3 py-3 text-sm leading-relaxed text-slate-100">{item.content}</div>
          <div className="flex justify-end px-3 pb-3"><FahamButton item={item} busy={busyId === item.id} onAcknowledge={(id) => run(id, onAcknowledge)} /></div>
        </article>
      })}
      {!items.length && <div className="rounded-2xl border border-dashed border-white/10 py-8 text-center text-sm text-slate-500">No new notifications.</div>}
    </div>
  </section>
}

export function NotificationLegend() {
  return <section className="rounded-[1.5rem] border border-white/10 bg-panel/80 p-4 sm:p-5">
    <h3 className="text-sm font-bold text-white">Colour guide</h3>
    <ul className="mt-3 grid gap-2 sm:grid-cols-3">
      {MODE_ORDER.map((key) => {
        const mode = NOTIFICATION_MODES[key]
        return <li key={key} className="flex items-start gap-2 text-sm text-slate-300"><span className={`mt-1 h-3.5 w-3.5 shrink-0 rounded-full ${mode.chip}`} /><span><b className="text-white">{mode.colour} = {mode.label}</b> ({mode.description})</span></li>
      })}
    </ul>
  </section>
}

// Inbox: notifikasi yang dah di-X. CONTENT sahaja, latar ikut warna mode. Staff tak boleh padam.
export function NotificationsInbox({ items, onAcknowledge }) {
  const [busyId, run] = useBusy()
  return <div className="grid gap-5">
    <NotificationLegend />
    <div className="grid gap-3">
      {items.map((item) => {
        const mode = modeInfo(item.mode)
        return <article key={item.id} className={`rounded-2xl border p-4 ${mode.body}`}>
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{when(item.created_at)}</div>
          <div className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-100">{item.content}</div>
          <div className="mt-3 flex justify-end"><FahamButton item={item} busy={busyId === item.id} onAcknowledge={(id) => run(id, onAcknowledge)} /></div>
        </article>
      })}
      {!items.length && <div className="rounded-2xl border border-dashed border-white/10 py-10 text-center text-sm text-slate-500">Inbox is empty. Notifications you hide with X appear here.</div>}
    </div>
  </div>
}
