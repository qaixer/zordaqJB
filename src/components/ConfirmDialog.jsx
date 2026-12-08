import { useEffect } from 'react'
import { AlertCircle } from 'lucide-react'

// Dialog pengesahan dalam app (ganti window.confirm). z-[60] supaya di atas modal z-50.
export default function ConfirmDialog({ open, title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', onConfirm, onCancel, busy = false }) {
  useEffect(() => {
    if (!open) return undefined
    const onKey = (event) => { if (event.key === 'Escape') onCancel?.() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onCancel])
  if (!open) return null
  return <div className="fixed inset-0 z-[60] grid place-items-center bg-black/75 p-4" role="dialog" aria-modal="true" onMouseDown={(event) => { if (event.target === event.currentTarget) onCancel?.() }}>
    <section className="w-full max-w-md rounded-[1.5rem] border border-white/10 bg-panel p-5 shadow-2xl">
      <div className="flex items-start gap-3"><div className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-ember/15 text-ember"><AlertCircle size={19} /></div><div className="min-w-0"><h3 className="text-lg font-black text-white">{title}</h3><div className="mt-2 break-words text-sm leading-relaxed text-slate-300">{message}</div></div></div>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <button type="button" onClick={onCancel} disabled={busy} className="inline-flex min-h-11 items-center justify-center rounded-2xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-white hover:bg-white/10 disabled:opacity-50">{cancelLabel}</button>
        <button type="button" onClick={onConfirm} disabled={busy} autoFocus className="inline-flex min-h-11 items-center justify-center rounded-2xl bg-electric px-4 text-sm font-semibold text-ink hover:bg-white disabled:opacity-50">{confirmLabel}</button>
      </div>
    </section>
  </div>
}
