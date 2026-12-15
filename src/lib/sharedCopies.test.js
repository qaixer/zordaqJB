// Edge function workshop-mcp guna salinan src/lib/leave.js & date.js dalam supabase/functions/_shared/
// (bundler edge function tak ambil fail di luar supabase/functions). Test ini pastikan salinan sentiasa sama.
// Gagal? Jalankan:  cp src/lib/leave.js src/lib/date.js supabase/functions/_shared/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

for (const name of ['leave.js', 'date.js']) {
  test(`supabase/functions/_shared/${name} sama dengan src/lib/${name}`, () => {
    const source = readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')
    const copy = readFileSync(new URL(`../../supabase/functions/_shared/${name}`, import.meta.url), 'utf8')
    assert.equal(copy, source)
  })
}
