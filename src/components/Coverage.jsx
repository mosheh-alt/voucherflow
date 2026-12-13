import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase.js'
import { date, money } from '../lib/format.js'

// Coverage per company: what is still to send, what was sent and is waiting, what came back on a remittance
// and what is paid into the bank (matched automatically from Toirem Management's remittances and bank lines).
// Below it: vouchers sent more than 3 weeks ago that no remittance has mentioned yet.
export default function Coverage() {
  const [rows, setRows] = useState(null)
  const [late, setLate] = useState([])
  const [problem, setProblem] = useState(null)
  const [busy, setBusy] = useState(false)

  async function load() {
    try {
      const [{ data, error }, { data: overdue }] = await Promise.all([
        supabase.from('coverage').select('*').order('company'),
        supabase.from('vouchers').select('id, voucher_number, amount, sent_at, batch_id, companies(name)')
          .eq('status', 'sent').is('deleted_at', null).lt('sent_at', new Date(Date.now() - 21 * 864e5).toISOString()).order('sent_at').limit(200),
      ])
      if (error) throw error
      setRows(data || []); setLate(overdue || [])
    } catch (e) { setProblem(e.message || String(e)) }
  }
  useEffect(() => { load() }, [])

  async function checkNow() {
    setBusy(true)
    try { const { error } = await supabase.schema('public').rpc('vf_match_payments'); if (error) throw error; await load() } catch (e) { setProblem(e.message || String(e)) } finally { setBusy(false) }
  }

  if (problem) return <div className="alert warn">Coverage: {problem}</div>
  if (!rows) return <p className="muted">Loading coverage…</p>
  const tot = (k) => rows.reduce((a, r) => a + Number(r[k] || 0), 0)
  return (
    <>
      <div className="page-head" style={{ marginTop: 8 }}>
        <div>
          <h2>Coverage</h2>
          <div className="muted small">Matched automatically with the companies' remittances and the bank, each time bank statements are uploaded in Toirem Management.</div>
        </div>
        <button className="btn" onClick={checkNow} disabled={busy}>{busy ? 'Checking…' : 'Check again now'}</button>
      </div>
      <table className="table">
        <thead><tr><th>Company</th><th className="num">To send</th><th className="num">Sent, waiting</th><th className="num">On a remittance</th><th className="num">Paid</th><th className="num">Not valid</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.company_id}>
              <td><Link to={`/vouchers?view=all&company=${r.company_id}`}>{r.company}</Link></td>
              <td className="num">{r.to_send ? <>{r.to_send} · {money(r.to_send_amount)}</> : '—'}</td>
              <td className="num">{r.sent_waiting ? <>{r.sent_waiting} · {money(r.sent_waiting_amount)}{r.overdue ? <span className="tag warn" title="Sent more than 3 weeks ago"> {r.overdue} late</span> : null}</> : '—'}</td>
              <td className="num">{r.received ? <>{r.received} · {money(r.received_amount)}</> : '—'}</td>
              <td className="num">{r.paid ? <>{r.paid} · {money(r.paid_amount)}</> : '—'}</td>
              <td className="num">{r.not_valid || '—'}</td>
            </tr>
          ))}
          <tr className="total">
            <td><strong>Total</strong></td>
            <td className="num"><strong>{tot('to_send')} · {money(tot('to_send_amount'))}</strong></td>
            <td className="num"><strong>{tot('sent_waiting')} · {money(tot('sent_waiting_amount'))}</strong></td>
            <td className="num"><strong>{tot('received')} · {money(tot('received_amount'))}</strong></td>
            <td className="num"><strong>{tot('paid')} · {money(tot('paid_amount'))}</strong></td>
            <td className="num"><strong>{tot('not_valid')}</strong></td>
          </tr>
        </tbody>
      </table>
      <h3 style={{ marginTop: 18 }}>Sent over 3 weeks ago, no remittance yet</h3>
      {late.length === 0 ? <p className="muted">None — every voucher sent more than 3 weeks ago has come back on a remittance.</p> : (
        <table className="table">
          <thead><tr><th>Company</th><th>Voucher no.</th><th className="num">Amount</th><th>Sent</th><th></th></tr></thead>
          <tbody>{late.map((v) => (
            <tr key={v.id}><td>{v.companies?.name || '—'}</td><td>{v.voucher_number}</td><td className="num">{money(v.amount)}</td><td>{date(v.sent_at)}</td>
              <td><Link to={`/batches/${v.batch_id}`}>Open batch</Link></td></tr>
          ))}</tbody>
        </table>
      )}
    </>
  )
}
