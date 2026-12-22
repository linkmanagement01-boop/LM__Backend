/**
 * Google Sheets for Press Release orders – through our Google Apps Script web app, which runs as the
 * team@rankmeup.in Google account (the sheets live in its Drive: LinkBrain / Press Release).
 * The script's code is in docs/pr-sheets-apps-script.gs.
 *
 * Env (Railway):
 *   PR_SHEETS_SCRIPT_URL – the web app link from Deploy (ends in /exec)
 *   PR_SHEETS_SECRET     – the same password that is set at the top of the script
 * Not set → "Send to Rajbir" still emails, just without a sheet and a Done button.
 */
const scriptUrl = () => String(process.env.PR_SHEETS_SCRIPT_URL || '').trim();
const configured = () => !!(scriptUrl() && String(process.env.PR_SHEETS_SECRET || '').trim());

async function call(action, payload = {}) {
    if (!configured()) throw new Error('Google Sheets is not set up yet (PR_SHEETS_SCRIPT_URL / PR_SHEETS_SECRET)');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 45000);
    try {
        // Apps Script answers a POST with a redirect to the result – fetch follows it
        const r = await fetch(scriptUrl(), {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ secret: String(process.env.PR_SHEETS_SECRET).trim(), action, ...payload }),
            redirect: 'follow',
            signal: ctl.signal
        });
        const raw = await r.text();
        let d;
        try { d = JSON.parse(raw); } catch {
            throw new Error(`the Google script did not answer properly (HTTP ${r.status}) – check it is deployed as a web app with access "Anyone"`);
        }
        if (!d.ok) throw new Error(d.error || 'Google script error');
        return d;
    } catch (e) {
        if (e.name === 'AbortError') throw new Error('Google did not answer in time – please try again');
        throw e;
    } finally { clearTimeout(timer); }
}

module.exports = {
    configured,
    /** { sheet_id?, order_number, title, package_name, doc_url, partner_email } → { id, url } (reuses sheet_id when it still exists) */
    createSheet: (p) => call('create', p),
    /** → { urls: [...] } every http(s) link typed under the "Published URL" header */
    readSheet: (sheetId) => call('read', { sheet_id: sheetId }),
    /** anyone with the link can view (for the client, at delivery) */
    shareView: (sheetId) => call('share_view', { sheet_id: sheetId })
};
