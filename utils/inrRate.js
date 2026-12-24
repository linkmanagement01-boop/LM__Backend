/**
 * ₹ per $1 for Razorpay top-ups (India).
 * Mode 'auto' (default): today's market rate from a free public source (no key), refreshed every 6 hours,
 *   plus an optional buffer % set by the admin. If the source is down, the last fetched rate is used;
 *   if there has never been one, the admin's fixed rate.
 * Mode 'manual': the admin's fixed rate (marketplace_plan_settings.inr_per_usd), as before.
 * Settings (marketplace_plan_settings): inr_rate_mode, inr_rate_markup_pct, inr_market_rate, inr_market_at, inr_per_usd.
 */
const { query } = require('../config/database');

const KEYS = { mode: 'inr_rate_mode', markup: 'inr_rate_markup_pct', market: 'inr_market_rate', marketAt: 'inr_market_at', manual: 'inr_per_usd' };
const MAX_AGE_MS = 6 * 60 * 60 * 1000;
const SOURCES = [
    { name: 'open.er-api.com', url: 'https://open.er-api.com/v6/latest/USD', pick: (d) => d?.rates?.INR },
    { name: 'frankfurter.dev (ECB)', url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR', pick: (d) => d?.rates?.INR }
];
const r2 = (x) => Math.round((Number(x) + Number.EPSILON) * 100) / 100;

const readSettings = async () => {
    const rows = (await query(`SELECT key, value FROM marketplace_plan_settings WHERE key = ANY($1)`, [Object.values(KEYS)])).rows;
    const v = (k) => rows.find(r => r.key === k)?.value;
    return {
        mode: v(KEYS.mode) === 'manual' ? 'manual' : 'auto',
        markup_pct: Number(v(KEYS.markup)) || 0,
        market_rate: Number(v(KEYS.market)) || null,
        market_at: v(KEYS.marketAt) || null,
        manual_rate: Number(v(KEYS.manual)) || null
    };
};
const save = (key, value) => query(
    `INSERT INTO marketplace_plan_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, String(value)]);

/** Ask the public sources for today's USD→INR rate; null when all fail */
async function fetchMarketRate() {
    for (const s of SOURCES) {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 8000);
        try {
            const r = await fetch(s.url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
            const rate = Number(s.pick(await r.json()));
            if (r.ok && rate >= 10 && rate <= 1000) return { rate: r2(rate), source: s.name };
        } catch (e) {
            console.error('INR rate source failed:', s.name, e.name === 'AbortError' ? 'timeout' : e.message);
        } finally { clearTimeout(t); }
    }
    return null;
}

let refreshing = null; // one fetch at a time
/** Refresh the stored market rate when it is older than 6 hours (or force) */
async function refreshMarketRate(force = false) {
    const st = await readSettings();
    const fresh = st.market_rate && st.market_at && Date.now() - Date.parse(st.market_at) < MAX_AGE_MS;
    if (fresh && !force) return st;
    if (!refreshing) {
        refreshing = (async () => {
            const got = await fetchMarketRate();
            if (got) { await save(KEYS.market, got.rate); await save(KEYS.marketAt, new Date().toISOString()); }
        })().finally(() => { refreshing = null; });
    }
    await refreshing;
    return readSettings();
}

/**
 * The rate used for new top-ups: { rate, mode, market_rate, market_at, markup_pct, manual_rate, source }
 * source: 'market' | 'last_market' (source down, last known rate) | 'manual' | 'none'
 */
async function current() {
    let st = await readSettings();
    if (st.mode === 'auto') {
        st = await refreshMarketRate().catch(() => st);
        if (st.market_rate) {
            const stale = !st.market_at || Date.now() - Date.parse(st.market_at) >= MAX_AGE_MS;
            return { ...st, rate: r2(st.market_rate * (1 + st.markup_pct / 100)), source: stale ? 'last_market' : 'market' };
        }
    }
    return { ...st, rate: st.manual_rate || null, source: st.manual_rate ? 'manual' : 'none' };
}

module.exports = { current, refreshMarketRate, KEYS, r2 };
