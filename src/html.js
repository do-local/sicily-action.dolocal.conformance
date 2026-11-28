/**
 * A human-readable copy of a report. It is NOT evidence: only the signed
 * `jws` of the JSON file counts.
 */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

const ETICHETTE = { passed: 'Passed', failed: 'Failed', incomplete: 'Incomplete', not_observed: 'Not observed', declared: 'Declared', pending: 'Not measured yet', skipped: 'Skipped' }

export function paginaDelRapporto(r) {
  const righe = (r.checks || [])
    .map((c) => `<tr class="${esc(c.outcome)}"><td><code>${esc(c.id)}</code></td><td>${c.mandatory ? 'yes' : 'no'}</td><td>${esc(c.basis)}</td><td>${esc(ETICHETTE[c.reason] || ETICHETTE[c.outcome] || c.outcome)}</td><td>${esc(c.detail)}</td><td>${(c.evidence || []).map((e) => `<code>${esc(e)}</code>`).join(' ')}</td></tr>`)
    .join('\n')
  const contratto = (r.contract?.results || [])
    .map((c) => `<tr class="${esc(c.outcome)}"><td><code>${esc(c.id)}</code></td><td>${esc(ETICHETTE[c.outcome] || c.outcome)}</td><td>${c.corroborated ? 'yes' : 'no'}</td><td>${esc(c.detail)}</td></tr>`)
    .join('\n')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Dolocal conformance report ${esc(r.reportId)}</title>
<style>
body{font:14px/1.5 system-ui,sans-serif;margin:24px;color:#1b1b1b;background:#fff}
table{border-collapse:collapse;width:100%;margin:12px 0 24px}td,th{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left;vertical-align:top}
tr.failed td{background:#fdecec}tr.passed td:nth-child(4){color:#176b2c}code{font-size:12px}
.verdetto{display:inline-block;padding:4px 10px;border-radius:4px;font-weight:600}
.verdetto.passed{background:#e3f4e8}.verdetto.failed{background:#fdecec}.verdetto.incomplete{background:#fff4d6}
.nota{color:#555}
</style></head><body>
<h1>Dolocal conformance report</h1>
<p class="nota">A readable copy. Only the signed JSON file is evidence; upload that one in the developer portal.</p>
<p><span class="verdetto ${esc(r.verdict)}">${esc(ETICHETTE[r.verdict] || r.verdict)}</span></p>
<ul>
<li>App: <code>${esc(r.appId)}</code> (sandbox client <code>${esc(r.clientId)}</code>)</li>
<li>Run: <code>${esc(r.runId)}</code>, report <code>${esc(r.reportId)}</code>, issued ${esc(r.issuedAt)}</li>
<li>Rules: ${esc(r.rules)}; suite ${esc(r.client?.name)} ${esc(r.client?.version)}</li>
<li>Declared capabilities: ${esc((r.capabilities || []).join(', ') || 'none')}</li>
<li>Behaviour observed from ${esc(r.behaviourFrom || '—')} to ${esc(r.behaviourTo || '—')}</li>
</ul>
<h2>Behaviour (computed by the sandbox)</h2>
<table><thead><tr><th>Check</th><th>Mandatory</th><th>Basis</th><th>Outcome</th><th>Detail</th><th>Requests</th></tr></thead><tbody>
${righe}
</tbody></table>
<h2>Contract coverage (reported by the suite)</h2>
<p class="nota">${esc(r.contract?.passed)} passed, ${esc(r.contract?.failed)} failed, ${esc(r.contract?.skipped)} skipped; ${esc(r.contract?.corroborated)} requests corroborated by the sandbox, ${esc(r.contract?.mismatched)} not matching its log.</p>
<table><thead><tr><th>Check</th><th>Outcome</th><th>Corroborated</th><th>Detail</th></tr></thead><tbody>
${contratto}
</tbody></table>
</body></html>
`
}
