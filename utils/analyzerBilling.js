/**
 * SEO Analyzer (marketplace) – how a Pro client pays for a run:
 *
 *   Option 1 "own API keys": the client saves their DataForSEO login + OpenAI key (encrypted here, AES-256-GCM).
 *            The run uses their keys, so the API cost is theirs and we charge nothing.
 *   Option 2 "credits":      the run is paid from the wallet at a fixed price per full audit
 *            (admin-set, marketplace_plan_settings). Written to wallet_histories like an order, so the wallet's
 *            12-month lots stay right; a failed or interrupted run is refunded in full (same lots, same expiry).
 */
const crypto = require('crypto');
const { query, transaction } = require('../config/database');

const DEFAULT_PRICES = { audit: 20 };
// audit = analysis + content strategy + link plan, run in one go
const KIND_NAME = { audit: 'full SEO audit', analysis: 'website analysis', content: 'content strategy' };
const cents = (v) => Math.round(Number(v || 0) * 100) / 100;

let ready = null;
const ensureSchema = () => (ready = ready || (async () => {
    await query(`
        CREATE TABLE IF NOT EXISTS marketplace_analyzer_keys (
            client_user_id INT PRIMARY KEY,
            d4s_login VARCHAR(255) NOT NULL,
            d4s_password_enc TEXT NOT NULL,
            openai_key_enc TEXT NOT NULL,
            checked_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
    await query(`
        CREATE TABLE IF NOT EXISTS marketplace_analyzer_charges (
            id SERIAL PRIMARY KEY,
            client_user_id INT NOT NULL,
            project_id INT,
            kind VARCHAR(20) NOT NULL,                 -- analysis | content
            amount NUMERIC(10,2) NOT NULL,
            status VARCHAR(12) NOT NULL DEFAULT 'charged', -- charged (run going) | used | refunded
            note TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
    await query(`CREATE INDEX IF NOT EXISTS marketplace_analyzer_charges_client_idx ON marketplace_analyzer_charges (client_user_id, created_at DESC)`);
    await query(`CREATE TABLE IF NOT EXISTS marketplace_plan_settings (key VARCHAR(40) PRIMARY KEY, value TEXT)`);
    await ensureRunsTable();
})().catch(err => { ready = null; throw err; }));

// ─── Prices ──────────────────────────────────────────────────────────
const getPrices = async () => {
    await ensureSchema();
    const v = Number((await query(`SELECT value FROM marketplace_plan_settings WHERE key = 'analyzer_price_audit'`)).rows[0]?.value);
    return { audit: v > 0 ? v : DEFAULT_PRICES.audit };
};
const setPrices = async ({ audit }) => {
    await ensureSchema();
    for (const [k, v] of [['audit', audit]]) {
        if (v === undefined) continue;
        const n = cents(v);
        if (!(n >= 0.5 && n <= 1000)) throw Object.assign(new Error('Prices must be between $0.50 and $1,000'), { statusCode: 400 });
        await query(`INSERT INTO marketplace_plan_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [`analyzer_price_${k}`, String(n)]);
    }
    return getPrices();
};

// ─── Own API keys (encrypted at rest) ────────────────────────────────
const secretKey = () => crypto.createHash('sha256').update(`${process.env.ANALYZER_KEYS_SECRET || process.env.JWT_SECRET || ''}:analyzer-keys`).digest();
const encrypt = (plain) => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
    const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
    return [iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join('.');
};
const decrypt = (packed) => {
    const [iv, tag, enc] = String(packed || '').split('.').map(x => Buffer.from(x || '', 'base64'));
    const d = crypto.createDecipheriv('aes-256-gcm', secretKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
};
const maskKey = (k) => (k ? `${k.slice(0, 3)}…${k.slice(-4)}` : '');
const maskLogin = (l) => { const [u, dom] = String(l).split('@'); return dom ? `${u.slice(0, 2)}${'•'.repeat(Math.max(2, u.length - 2))}@${dom}` : `${String(l).slice(0, 2)}•••`; };

/** Free checks (no paid calls): DataForSEO account info (balance) and OpenAI model list → { ok, errors, d4s_balance } */
const verifyKeys = async ({ d4s_login, d4s_password, openai }) => {
    const errors = {};
    let balance = null;
    try {
        const r = await fetch('https://api.dataforseo.com/v3/appendix/user_data', {
            headers: { Authorization: 'Basic ' + Buffer.from(`${d4s_login}:${d4s_password}`).toString('base64') }, signal: AbortSignal.timeout(20000)
        });
        const j = await r.json().catch(() => ({}));
        if (r.status === 401 || j.status_code === 40100) errors.dataforseo = 'DataForSEO login or API password is wrong';
        else if (j.status_code !== 20000) errors.dataforseo = `DataForSEO: ${j.status_message || 'could not check the login'}`;
        else balance = Number(j.tasks?.[0]?.result?.[0]?.money?.balance ?? null);
    } catch { errors.dataforseo = 'Could not reach DataForSEO – please try again'; }
    try {
        const r = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${openai}` }, signal: AbortSignal.timeout(20000) });
        if (r.status === 401) errors.openai = 'OpenAI key is not valid';
        else if (!r.ok) errors.openai = `OpenAI: could not check the key (${r.status})`;
    } catch { errors.openai = 'Could not reach OpenAI – please try again'; }
    return { ok: !Object.keys(errors).length, errors, d4s_balance: Number.isFinite(balance) ? balance : null };
};

const saveKeys = async (clientId, { d4s_login, d4s_password, openai }) => {
    await ensureSchema();
    await query(
        `INSERT INTO marketplace_analyzer_keys (client_user_id, d4s_login, d4s_password_enc, openai_key_enc, checked_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (client_user_id) DO UPDATE SET d4s_login = EXCLUDED.d4s_login, d4s_password_enc = EXCLUDED.d4s_password_enc,
             openai_key_enc = EXCLUDED.openai_key_enc, checked_at = NOW(), updated_at = NOW()`,
        [clientId, d4s_login, encrypt(d4s_password), encrypt(openai)]
    );
};
const deleteKeys = async (clientId) => { await ensureSchema(); await query(`DELETE FROM marketplace_analyzer_keys WHERE client_user_id = $1`, [clientId]); };

/** Decrypted keys for a run (never sent to the browser) → { d4s_login, d4s_password, openai } | null */
const getCreds = async (clientId) => {
    await ensureSchema();
    const r = (await query(`SELECT * FROM marketplace_analyzer_keys WHERE client_user_id = $1`, [clientId])).rows[0];
    if (!r) return null;
    try { return { d4s_login: r.d4s_login, d4s_password: decrypt(r.d4s_password_enc), openai: decrypt(r.openai_key_enc) }; } catch { return null; }
};
/** What the client sees about their saved keys – masked */
const keysView = async (clientId) => {
    const c = await getCreds(clientId);
    if (!c) return { saved: false };
    const r = (await query(`SELECT checked_at, updated_at FROM marketplace_analyzer_keys WHERE client_user_id = $1`, [clientId])).rows[0];
    return { saved: true, d4s_login: maskLogin(c.d4s_login), openai: maskKey(c.openai), checked_at: r?.checked_at, updated_at: r?.updated_at };
};

// ─── Credits (wallet) ────────────────────────────────────────────────
/** Take the price of one run from the wallet → charge id. Throws { statusCode: 400 } when the balance is too low. */
const charge = async (clientId, projectId, kind, domain) => {
    await ensureSchema();
    const price = (await getPrices())[kind];
    return transaction(async (c) => {
        const wallet = (await c.query(`SELECT id, balance FROM wallets WHERE user_id = $1 ORDER BY id DESC LIMIT 1 FOR UPDATE`, [clientId])).rows[0];
        if (!wallet || Number(wallet.balance) + 1e-9 < price) {
            throw Object.assign(new Error(`Not enough balance: a ${KIND_NAME[kind]} is $${price.toFixed(2)}, your wallet has $${Number(wallet?.balance || 0).toFixed(2)}. Please add funds or use your own API keys.`), { statusCode: 400, code: 'low_balance' });
        }
        await c.query(`UPDATE wallets SET balance = balance - $1, updated_at = NOW() WHERE id = $2`, [price, wallet.id]);
        await c.query(
            `INSERT INTO wallet_histories (wallet_id, type, price, remarks, status, created_at, updated_at, approved_date) VALUES ($1,'Debit',$2,$3,1,NOW(),NOW(),NOW())`,
            [wallet.id, price, `SEO Analyzer – ${KIND_NAME[kind]} of ${domain}`]
        );
        return (await c.query(
            `INSERT INTO marketplace_analyzer_charges (client_user_id, project_id, kind, amount) VALUES ($1, $2, $3, $4) RETURNING id`,
            [clientId, projectId, kind, price]
        )).rows[0].id;
    });
};

const markUsed = (chargeId) => query(`UPDATE marketplace_analyzer_charges SET status = 'used', updated_at = NOW() WHERE id = $1 AND status = 'charged'`, [chargeId]);

/** Full refund of a run that failed / was interrupted (only once) */
const refund = async (chargeId, reason) => {
    const done = await transaction(async (c) => {
        const ch = (await c.query(`SELECT * FROM marketplace_analyzer_charges WHERE id = $1 AND status = 'charged' FOR UPDATE`, [chargeId])).rows[0];
        if (!ch) return null;
        const wallet = (await c.query(`SELECT id FROM wallets WHERE user_id = $1 ORDER BY id DESC LIMIT 1 FOR UPDATE`, [ch.client_user_id])).rows[0];
        if (!wallet) return null;
        const domain = ch.project_id ? (await c.query(`SELECT client_domain FROM client_analyzer_projects WHERE id = $1`, [ch.project_id])).rows[0]?.client_domain : null;
        await c.query(`UPDATE wallets SET balance = balance + $1, updated_at = NOW() WHERE id = $2`, [ch.amount, wallet.id]);
        await c.query(
            `INSERT INTO wallet_histories (wallet_id, type, price, remarks, status, created_at, updated_at, approved_date) VALUES ($1,'Credit',$2,$3,1,NOW(),NOW(),NOW())`,
            [wallet.id, ch.amount, `Refund – SEO Analyzer ${KIND_NAME[ch.kind] || ch.kind}${domain ? ` of ${domain}` : ''} did not finish`]
        );
        await c.query(`UPDATE marketplace_analyzer_charges SET status = 'refunded', note = $2, updated_at = NOW() WHERE id = $1`, [ch.id, String(reason || '').slice(0, 500)]);
        return { ...ch, domain };
    });
    if (done) {
        require('./marketplaceNotify').notifyRefund({
            clientUserId: done.client_user_id, amount: Number(done.amount), reason: 'The run did not finish',
            what: `SEO Analyzer ${KIND_NAME[done.kind] || done.kind}${done.domain ? ` of ${done.domain}` : ''}`
        }).catch(() => {});
    }
    return done;
};

/** Charges whose run never finished (server restarted mid-run) → refunded; their run log → failed. isRunning(projectId) from the engine. */
const refundInterrupted = async (isRunning) => {
    await ensureSchema();
    const stuck = (await query(`SELECT id, project_id FROM marketplace_analyzer_charges WHERE status = 'charged' AND created_at < NOW() - INTERVAL '50 minutes'`)).rows;
    for (const ch of stuck) if (!isRunning(ch.project_id)) await refund(ch.id, 'Run was interrupted');
    const runs = (await query(`SELECT id, project_id FROM marketplace_analyzer_runs WHERE status = 'running' AND started_at < NOW() - INTERVAL '50 minutes'`)).rows;
    for (const r of runs) if (!isRunning(r.project_id)) await finishRun(r.id, 'failed', 'Run was interrupted');
};

// ─── Run log (admin: who ran which audit, how it was paid, what it cost us) ──
const ensureRunsTable = async () => {
    await query(`
        CREATE TABLE IF NOT EXISTS marketplace_analyzer_runs (
            id SERIAL PRIMARY KEY,
            client_user_id INT NOT NULL,
            project_id INT,
            domain VARCHAR(255),
            kind VARCHAR(20) NOT NULL DEFAULT 'audit',
            pay_with VARCHAR(10) NOT NULL,              -- credits | keys
            charge_id INT,
            price NUMERIC(10,2),                        -- what the client paid (credits only)
            status VARCHAR(12) NOT NULL DEFAULT 'running', -- running | done | failed
            error TEXT,
            api_cost NUMERIC(10,4),                     -- DataForSEO + OpenAI cost of this run (ours for credits, the client's for keys)
            started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            finished_at TIMESTAMPTZ
        )`);
    await query(`CREATE INDEX IF NOT EXISTS marketplace_analyzer_runs_started_idx ON marketplace_analyzer_runs (started_at DESC)`);
};

const startRunLog = async ({ clientId, projectId, domain, payWith, chargeId = null, price = null }) => {
    await ensureSchema();
    return (await query(
        `INSERT INTO marketplace_analyzer_runs (client_user_id, project_id, domain, pay_with, charge_id, price) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [clientId, projectId, domain, payWith, chargeId, price]
    )).rows[0].id;
};

/** Close a run: status + the API cost logged for its project since it started */
const finishRun = (runId, status, error = null) => query(
    `UPDATE marketplace_analyzer_runs r SET status = $2, error = $3, finished_at = NOW(),
         api_cost = (SELECT COALESCE(SUM(u.cost_usd), 0) FROM client_analyzer_usage u WHERE u.project_id = r.project_id AND u.created_at >= r.started_at)
     WHERE r.id = $1 AND r.status = 'running'`,
    [runId, status, error ? String(error).slice(0, 500) : null]
).catch(e => console.error('[Analyzer] finishRun', e.message));

module.exports = { ensureSchema, getPrices, setPrices, verifyKeys, saveKeys, deleteKeys, getCreds, keysView, charge, markUsed, refund, refundInterrupted, startRunLog, finishRun, KIND_NAME };
