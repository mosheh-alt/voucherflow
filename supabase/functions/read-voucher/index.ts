// VoucherFlow — read-voucher (version 11: stamps limiting validity; handwritten Hebrew dates read right to left; short Hebrew-date years kept as written; reads one area a person marked; company mix-ups learned; health check; answers through a fixed form, so replies are always readable; learns from checked vouchers, their layout and the corrections people made)
// Reads one charity voucher image with Claude and returns the details it can see.
// The Claude API key is stored as the Supabase secret ANTHROPIC_API_KEY and never leaves this function.
import { createClient } from 'jsr:@supabase/supabase-js@2'

// The app checks this number and warns when this function needs updating.
const VERSION = 11

const MODELS: Record<string, string> = {
  fast: 'claude-haiku-5-5',     // first read: quick and very cheap
  strong: 'claude-sonnet-5-5',  // second try on vouchers where something is still missing
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
}

type Crop = { label: string; image: string }
// A voucher of the same company already checked by a person: its picture and the correct values.
type Example = { image: string; answer: Record<string, unknown> }
// A close-up from a checked voucher with what it really says (teaches this company's number shapes).
type Sample = { text: string; image: string }

// Keeps only sensible [left, top, width, height] boxes (fractions 0–1).
function cleanBoxes(b: unknown) {
  const out: Record<string, number[]> = {}
  if (!b || typeof b !== 'object') return out
  for (const k of ['voucher_number', 'account_number', 'amount', 'date']) {
    const v = (b as Record<string, unknown>)[k]
    if (!Array.isArray(v) || v.length !== 4) continue
    const n = v.map(Number)
    if (n.some((x) => !Number.isFinite(x) || x < 0 || x > 1) || n[2] <= 0 || n[3] <= 0) continue
    out[k] = n.map((x) => Math.round(x * 1000) / 1000)
  }
  return out
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405)

  try {
    // Only signed-in, active VoucherFlow users may use this.
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    })
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return json({ error: 'Not signed in' }, 401)
    // VoucherFlow lives in Toirem Management's database: an active VoucherFlow user on Toirem's staff list
    const { data: active } = await supabase.rpc('vf_active')
    if (!active) return json({ error: 'Account not active' }, 403)

    const apiKey = Deno.env.get('ANTHROPIC_API_KEY')
    if (!apiKey) return json({ error: 'ANTHROPIC_API_KEY secret is not set in Supabase' }, 500)

    const body = await req.json()
    // Health check from the app: is this function up to date and is the AI key set?
    if (body?.ping) return json({ version: VERSION, key: Boolean(apiKey) })
    const { image, media_type, companies, company, hints, model } = body
    const crops: Crop[] = Array.isArray(body.crops) ? body.crops.slice(0, 6) : []
    const examples: Example[] = Array.isArray(body.examples) ? body.examples.filter((e: Example) => e?.image).slice(0, 4) : []
    const samples: Sample[] = Array.isArray(body.samples) ? body.samples.filter((e: Sample) => e?.image).slice(0, 6) : []
    const facts = typeof body.facts === 'string' ? body.facts.slice(0, 4000) : ''
    if (!image || typeof image !== 'string') return json({ error: 'No image sent' }, 400)
    const size = image.length + [...crops, ...examples, ...samples].reduce((n, c) => n + (c.image?.length || 0), 0)
    if (size > 12_000_000) return json({ error: 'Images too large' }, 413)
    const names: string[] = Array.isArray(companies) ? companies.slice(0, 100).map(String) : []
    const modelId = MODELS[model] || MODELS.fast

    const about = company
      ? `This voucher is from ${company}.${hints ? `\nLayout notes for ${company} vouchers: ${hints}` : ''}` +
        (facts ? `\nWhat we know from ${company} vouchers already checked by people: ${facts}` : '')
      : `The company that issued it is one of: ${JSON.stringify(names)}` +
        (facts ? `\nMix-ups people corrected before (avoid them): ${facts}` : '')

    // A person marked where one detail is: read only that detail from the close-up.
    const FIELD_NAMES: Record<string, string> = { voucher_number: 'voucher number', account_number: 'donor account number', amount: 'amount', date: 'date' }
    const onlyField = typeof body.only_field === 'string' && FIELD_NAMES[body.only_field] ? body.only_field : null
    const focus = onlyField
      ? `\nIMPORTANT: the image is a close-up of the place on the voucher where a person says the ${FIELD_NAMES[onlyField]} is. Read ONLY the ${FIELD_NAMES[onlyField]} from it (fill "${onlyField}"); give null for every other field.`
      : ''
    const instructions = `This is a scanned UK charity voucher (like a cheque) issued by a voucher company to a donor.
${about}${focus}
${examples.length ? `You were first shown ${examples.length} example voucher(s) from the same company with their correct readings, checked by a person. Use them to learn where each detail is and how it looks (e.g. handwriting style, number length) — but read THIS voucher's own values; never copy values from the examples.` : ''}
${samples.length ? `You were also shown close-ups from checked vouchers of the same company with what they really say — study how this company's digits and handwriting look, so you read the same shapes correctly here.` : ''}
${crops.length ? `After the full voucher you also get zoomed close-ups of parts of it (labelled) — use them to read small print.` : ''}

Give your answer by calling the record_voucher tool with these fields:
{"company": string|null, "voucher_number": string|null, "account_number": string|null,
 "amount": number|null, "amount_words": string|null,
 "date": "YYYY-MM-DD"|null, "date_text": string|null, "date_hebrew": string|null,
 "unsure": string[],
 "boxes": {"voucher_number": [l,t,w,h], "account_number": [l,t,w,h], "amount": [l,t,w,h], "date": [l,t,w,h]}}

How to read each field:
- company: ${company ? `"${company}".` : 'chosen EXACTLY from the list above, or null if unsure.'}
- voucher_number: the voucher's own number as printed (digits only), not the barcode text.
- account_number: the donor account number exactly as printed or written, keeping leading zeros.
- amount: amounts are often HANDWRITTEN — read them. Use the figure in the £ box and check it against the amount
  written in words (e.g. "Two Pounds only" = 2). If figures and words agree, give the amount. If only one is
  readable, give that. If they clearly disagree, give null. Put the words, as written, in amount_words.
- date: the date written or printed on the voucher. It is often handwritten, and may be in the Hebrew (Jewish)
  calendar, e.g. ט"ו חשון תשפ"ז. Put the date exactly as written in date_text.
  If it is a Hebrew date (a Hebrew month name, even with an ordinary short year like "10 ניסן 26"): put it in date_hebrew
  as "day monthname year" with an English month name, e.g. "15 Cheshvan 5787" (use Adar I / Adar II where relevant),
  and set date to null — it will be converted exactly. Write the YEAR EXACTLY AS WRITTEN on the voucher, as a number:
  תשפ"ו → 5786, פ"ו or פו → 86, 26 → 26 — do not convert it yourself.
  Month names written in English letters (e.g. 6/MAY/26 = 6 May 2026) are ordinary dates.
  HANDWRITTEN HEBREW DATES are written in Hebrew cursive, RIGHT TO LEFT, usually entirely in Hebrew letters:
  the DAY is the rightmost word (in letters: א–ל, e.g. ט״ו = 15, כ״ו = 26), then the MONTH, then the YEAR on the left
  (e.g. פ״ו). Cursive Hebrew letters can look like Latin letters or digits — ו like 1 or I, פ like 0, ס like o,
  כ like C, ט like 6 — so something that looks like "10" or "IC" inside a Hebrew date is almost always Hebrew letters
  (e.g. "10" at the left end = פו, the year), not digits. Read the whole date as Hebrew before deciding.
  If you can't make out the Hebrew month with confidence, put "date" in unsure.
  Otherwise give date as YYYY-MM-DD (UK order: day/month/year) and date_hebrew null.
- boxes: for each field you found, WHERE it is on the full voucher image (not the close-ups): [left, top, width, height]
  as fractions of the image width and height (0 to 1), tightly around the value itself (not its label). Leave out fields you didn't find.
- valid_months: if a STAMP, sticker or separate note on the voucher limits how long it is valid (e.g. a red stamp
  "VALID FOR 3 MONTHS"), give that number of months. Look carefully — such stamps are often red, slanted or faint and
  can be anywhere, often near the date. The company's normal printed wording that is part of the form (e.g. "VALID FOR
  6 MONTHS FROM ABOVE DATE" printed under the date line) does NOT count: if there is no extra stamp or note, give null.
- unsure: names of the fields above you could read but are NOT sure about (e.g. a digit that could be 1 or 7), else [].
- Use null for anything you cannot read. Do not invent values.`

    const content: unknown[] = []
    examples.forEach((ex, i) => {
      content.push({ type: 'text', text: `Example ${i + 1} (already checked by a person). Correct reading: ${JSON.stringify(ex.answer)}` })
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: ex.image } })
    })
    for (const sm of samples) {
      content.push({ type: 'text', text: `Close-up from a checked voucher: ${String(sm.text || '')}` })
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: sm.image } })
    }
    content.push(
      { type: 'text', text: onlyField ? 'The marked area:' : examples.length || samples.length ? 'Now the voucher to read — full voucher:' : 'Full voucher:' },
      { type: 'image', source: { type: 'base64', media_type: media_type || 'image/jpeg', data: image } },
    )
    for (const c of crops) {
      if (!c?.image) continue
      content.push({ type: 'text', text: `Close-up: ${String(c.label || 'detail')}` })
      content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: c.image } })
    }
    content.push({ type: 'text', text: instructions })

    // The answer must be given through this form, so it can always be read (no free text to decode).
    const box = { type: 'array', items: { type: 'number' }, description: '[left, top, width, height] as fractions 0–1 of the full image' }
    const nullable = (type: string) => ({ type: [type, 'null'] })
    const tool = {
      name: 'record_voucher',
      description: 'Record the details read from the voucher.',
      input_schema: {
        type: 'object',
        properties: {
          company: nullable('string'),
          voucher_number: nullable('string'),
          account_number: nullable('string'),
          amount: nullable('number'),
          amount_words: nullable('string'),
          date: nullable('string'),
          date_text: nullable('string'),
          date_hebrew: nullable('string'),
          valid_months: nullable('number'),
          unsure: { type: 'array', items: { type: 'string' } },
          boxes: { type: 'object', properties: { voucher_number: box, account_number: box, amount: box, date: box } },
        },
        required: ['company', 'voucher_number', 'account_number', 'amount', 'date'],
      },
    }
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: modelId,
        max_tokens: 1500,
        tools: [tool],
        tool_choice: { type: 'tool', name: 'record_voucher' },
        messages: [{ role: 'user', content }],
      }),
    })
    const out = await res.json()
    if (!res.ok) {
      // Busy / too many requests: tell the app to wait and try again.
      const busy = res.status === 429 || res.status === 529 || res.status >= 500
      return json({
        error: out?.error?.message || `Claude API error ${res.status}`,
        retry_after: Number(res.headers.get('retry-after')) || null,
      }, busy ? 429 : 502)
    }

    // Normally the answer is in the form; older-style text replies are still accepted as a fallback.
    const used = (out.content || []).find((c: { type: string; name?: string }) => c.type === 'tool_use' && c.name === 'record_voucher')
    // deno-lint-ignore no-explicit-any
    let f: any = used?.input ?? null
    if (!f) {
      const text = (out.content || []).filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('')
      const match = text.match(/\{[\s\S]*\}/)
      try { f = match ? JSON.parse(match[0]) : null } catch { f = null }
      if (!f) return json({ error: `Could not understand the reply (stopped: ${out.stop_reason}): ${text.slice(0, 200)}` }, 502)
    }
    const str = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v).trim())

    return json({
      company: company || (names.includes(f.company) ? f.company : null),
      voucher_number: str(f.voucher_number)?.replace(/\s+/g, '') ?? null,
      account_number: str(f.account_number)?.replace(/\s+/g, '') ?? null,
      amount: Number(f.amount) > 0 ? Math.round(Number(f.amount) * 100) / 100 : null,
      amount_words: str(f.amount_words),
      date: /^\d{4}-\d{2}-\d{2}$/.test(f.date || '') ? f.date : null,
      date_text: str(f.date_text),
      date_hebrew: str(f.date_hebrew),
      boxes: cleanBoxes(f.boxes),
      valid_months: Number(f.valid_months) > 0 && Number(f.valid_months) <= 24 ? Math.round(Number(f.valid_months)) : null,
      unsure: Array.isArray(f.unsure) ? f.unsure.map(String).slice(0, 10) : [],
      examples_used: examples.length,
      model: modelId,
      version: VERSION,
    })
  } catch (e) {
    return json({ error: (e as Error).message || 'Unexpected error' }, 500)
  }
})
