import { useEffect, useRef, useState } from 'react'
import { Flag, Loader2, Send } from 'lucide-react'
import { Button, Notice, Panel, textareaClass, wrapClass } from './ui'
import { formatDate, formatTime } from '../../lib/date'

function Message({ message, flagged, onFlag, disabled }) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const mine = message.role === 'user'
  return <div className={`grid min-w-0 gap-1 ${mine ? 'justify-items-end' : 'justify-items-start'}`}>
    <div className={`min-w-0 max-w-[92%] rounded-2xl px-3.5 py-2.5 text-sm leading-6 ${mine ? 'bg-electric/15 text-white' : 'bg-white/5 text-slate-200'} ${wrapClass}`}>{message.content}</div>
    {message.outdated && <span className="text-xs text-ember">Outdated: the reference, model or engine changed after this reply. Do not use its values.</span>}
    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
      <span>{mine ? 'Technician' : 'AI'} · {formatDate(message.created_at, { year: undefined })} {formatTime(message.created_at)}{message.cost_usd > 0 ? ` · USD ${Number(message.cost_usd).toFixed(3)}` : ''}</span>
      {!mine && (flagged
        ? <span className="text-ember">Marked as wrong</span>
        : <button type="button" onClick={() => setOpen((value) => !value)} className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 hover:bg-white/5 hover:text-white"><Flag size={12} /> Wrong suggestion</button>)}
    </div>
    {open && !flagged && <div className="flex w-full min-w-0 gap-2">
      <input value={note} onChange={(event) => setNote(event.target.value)} maxLength={1000} placeholder="What is wrong? (optional)" className="min-h-10 min-w-0 flex-1 rounded-xl border border-white/10 bg-ink/60 px-3 text-sm text-white outline-none focus:border-electric/70" />
      <Button variant="secondary" disabled={disabled} onClick={() => onFlag(message.id, note)}>Send</Button>
    </div>}
  </div>
}

export default function DiagChat({ data, draft, setDraft, open, processing, working, blocked, onAnalyse, onFlag }) {
  const list = useRef(null)
  const count = data.messages.length
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight }, [count, processing])
  const flagged = new Set((data.feedback || []).map((item) => item.message_id))
  const failed = data.request?.status === 'gagal' ? data.request.error : null
  const text = draft.chat || ''
  return <Panel title="Diagnostic chat" action={<span className="text-xs text-slate-500">{data.limits.messages_used}/{data.limits.messages_max} messages</span>}>
    <div ref={list} className="grid max-h-[55vh] min-h-24 min-w-0 content-start gap-3 overflow-y-auto pr-1">
      {!count && <p className="text-sm text-slate-500">No messages yet. Fill in the case info, then press Analyse.</p>}
      {data.messages.map((message) => <Message key={message.id} message={message} flagged={flagged.has(message.id)} onFlag={onFlag} disabled={Boolean(working)} />)}
      {processing && <div className="flex items-center gap-2 text-sm text-electric"><Loader2 size={16} className="animate-spin" /> AI is working. This can take up to 2 minutes.</div>}
    </div>
    {open && <div className="mt-3 grid min-w-0 gap-2">
      {failed && <Notice tone="red">Last AI request failed: {failed}</Notice>}
      {blocked && <Notice>{blocked}</Notice>}
      <textarea rows={3} maxLength={3000} value={text} onChange={(event) => setDraft('chat', event.target.value)} placeholder="Example: Measured coil cylinder 2, no signal. What next?" className={textareaClass} />
      <Button disabled={Boolean(blocked) || processing || Boolean(working)} onClick={onAnalyse}><Send size={15} /> {working === 'analyse' ? 'Sending…' : text.trim() ? 'Send and analyse' : 'Analyse latest readings'}</Button>
    </div>}
  </Panel>
}
