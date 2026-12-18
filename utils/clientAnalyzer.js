/**
 * Client Analyzer – admin/manager paste a client's site → metrics, competitors, link gap and a link plan from our sites.
 *
 * Data sources (cheapest first):
 *   - SerpApi (free plan, 250 searches/month): finds competitors from Google results for the client's keywords
 *   - DataForSEO (pay per use, from the account balance):
 *       Labs ranked_keywords        → client's top keywords + top pages + organic traffic
 *       Labs competitors_domain     → competitors (only when SerpApi can't be used)
 *       Labs bulk_traffic_estimation→ organic traffic of client + competitors (1 call)
 *       Backlinks bulk_pages_summary→ authority, backlinks, referring domains of client + competitors (1 call)
 *       Backlinks domain_intersection → link gap: sites linking to competitors but not to the client
 *       Backlinks bulk_ranks        → authority of the link-gap sites (1 call)
 *   - OpenAI: client's category / niche words + anchor ideas for the target pages
 *   - Our database (free): which of our approved sites fit the client, and which gap sites we already have
 *
 * Money guards: every paid call is logged with the real cost DataForSEO / OpenAI report; a run is refused when today's
 * spend + the run's estimate would pass CLIENT ANALYZER daily cap (DATAFORSEO_DAILY_LIMIT_USD, default $2), and stops
 * between steps if the cap is reached. Opening a saved analysis never calls anything paid.
 */

const { query } = require('../config/database');
const { getPage } = require('./postScore');

// ─── Settings ───────────────────────────────────────────────────────
const env = (k) => String(process.env[k] || '').trim();
const DAILY_CAP = () => Number(env('DATAFORSEO_DAILY_LIMIT_USD')) || 2;
const SERP_PROVIDER = () => (env('CLIENT_ANALYZER_SERP_PROVIDER') || 'auto').toLowerCase(); // auto | serpapi | dataforseo
const OPENAI_MODEL = () => env('OPENAI_MODEL') || 'gpt-5.4-mini';
const OPENAI_PRICE_IN = () => Number(env('OPENAI_PRICE_IN')) || 0.75;
const OPENAI_PRICE_OUT = () => Number(env('OPENAI_PRICE_OUT')) || 4.5;

const configured = () => ({
    dataforseo: !!(env('DATAFORSEO_LOGIN') && env('DATAFORSEO_PASSWORD')),
    serpapi: !!env('SERPAPI_KEY'),
    openai: !!env('OPENAI_API_KEY')
});

/** Estimated cost of one run (USD) – shown before running, used by the cap check */
const ESTIMATE = { normal: 0.19, deep: 0.35, content: 0.6, plan: 0.06, full: 1.2 }; // full = analysis + content strategy + link plan (marketplace audit)
const COMPETITORS = 5;
const SERP_KEYWORDS = 5;
const GAP_LIMIT = 500;
const GAP_RANKED = 300;
const DEEP_PER_COMPETITOR = 200;

const COUNTRIES = {
    us: { name: 'United States', loc: 2840, lang: 'en', gl: 'us' },
    uk: { name: 'United Kingdom', loc: 2826, lang: 'en', gl: 'uk' },
    in: { name: 'India', loc: 2356, lang: 'en', gl: 'in' },
    ca: { name: 'Canada', loc: 2124, lang: 'en', gl: 'ca' },
    au: { name: 'Australia', loc: 2036, lang: 'en', gl: 'au' },
    nz: { name: 'New Zealand', loc: 2554, lang: 'en', gl: 'nz' },
    ie: { name: 'Ireland', loc: 2372, lang: 'en', gl: 'ie' },
    za: { name: 'South Africa', loc: 2710, lang: 'en', gl: 'za' },
    sg: { name: 'Singapore', loc: 2702, lang: 'en', gl: 'sg' },
    ae: { name: 'United Arab Emirates', loc: 2784, lang: 'en', gl: 'ae' },
    de: { name: 'Germany', loc: 2276, lang: 'de', gl: 'de' },
    fr: { name: 'France', loc: 2250, lang: 'fr', gl: 'fr' },
    es: { name: 'Spain', loc: 2724, lang: 'es', gl: 'es' },
    it: { name: 'Italy', loc: 2380, lang: 'it', gl: 'it' },
    nl: { name: 'Netherlands', loc: 2528, lang: 'nl', gl: 'nl' }
};

// Sites that rank for everything – never useful as "competitors" or as outreach targets
const GIANT_RE = /(^|\.)(wikipedia|wikihow|youtube|reddit|quora|facebook|instagram|linkedin|twitter|x|pinterest|tiktok|medium|yelp|google|apple|microsoft|amazon|flipkart|myntra|nykaa|snapdeal|meesho|ajio|indiamart|justdial|ebay|walmart|etsy|imdb|tripadvisor|indeed|glassdoor|bing|yahoo|forbes|nytimes|bbc|cnn|webmd|healthline|mayoclinic|nih|github|stackoverflow|wordpress|blogspot|tumblr|wix|weebly|shopify|archive)\.[a-z.]{2,7}$/;
// Hosting / CDN / free-blog subdomains – not real sites to get a link from
const JUNK_RE = /(amazonaws\.com|cloudfront\.net|googleusercontent\.com|blogspot\.|wordpress\.com|wixsite\.com|weebly\.com|tumblr\.com|github\.io|herokuapp\.com|netlify\.app|vercel\.app|web\.app|firebaseapp\.com|sites\.google\.com|feedburner|archive\.org|translate\.goog|ampproject\.org)$/;

const cleanDomain = (raw) => {
    const d = String(raw || '').trim().toLowerCase()
        .replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/\.$/, '');
    return /^(?=.{4,253}$)([a-z0-9](-*[a-z0-9])*)(\.[a-z0-9](-*[a-z0-9])*)+$/.test(d) && /\.[a-z]{2,}$/.test(d) ? d : null;
};
const hostOf = (url) => { try { return cleanDomain(new URL(url).hostname); } catch { return cleanDomain(url); } };
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
const round = (v, d = 0) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

// ─── Schema ─────────────────────────────────────────────────────────
let ready = null;
const ensureSchema = () => (ready = ready || (async () => {
    await query(`
        CREATE TABLE IF NOT EXISTS client_analyzer_projects (
            id SERIAL PRIMARY KEY,
            name VARCHAR(255) NOT NULL,
            client_name VARCHAR(255),
            client_domain VARCHAR(255) NOT NULL,
            country VARCHAR(5) NOT NULL DEFAULT 'us',
            keywords JSONB NOT NULL DEFAULT '[]',
            notes TEXT,
            deep BOOLEAN NOT NULL DEFAULT FALSE,
            status VARCHAR(20) NOT NULL DEFAULT 'new',   -- new | running | ready | failed
            progress TEXT,
            error TEXT,
            data JSONB NOT NULL DEFAULT '{}',
            last_cost NUMERIC(10,4) NOT NULL DEFAULT 0,
            total_cost NUMERIC(10,4) NOT NULL DEFAULT 0,
            run_started_at TIMESTAMPTZ,
            analyzed_at TIMESTAMPTZ,
            created_by INT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
    await query(`
        CREATE TABLE IF NOT EXISTS client_analyzer_usage (
            id SERIAL PRIMARY KEY,
            project_id INT,
            provider VARCHAR(20) NOT NULL,               -- dataforseo | openai | serpapi
            endpoint VARCHAR(120),
            cost_usd NUMERIC(10,5) NOT NULL DEFAULT 0,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
    await query(`CREATE INDEX IF NOT EXISTS client_analyzer_usage_day_idx ON client_analyzer_usage (created_at)`);
    await query(`ALTER TABLE client_analyzer_usage ADD COLUMN IF NOT EXISTS payer VARCHAR(12) NOT NULL DEFAULT 'us'`);
    await query(`
        CREATE TABLE IF NOT EXISTS client_analyzer_items (
            id SERIAL PRIMARY KEY,
            project_id INT NOT NULL,
            kind VARCHAR(20) NOT NULL,                   -- ours (one of our sites) | outreach (a site we don't have yet)
            site_id INT,
            domain VARCHAR(255) NOT NULL,
            link_type VARCHAR(4) NOT NULL DEFAULT 'GP',  -- GP | NE
            target_url TEXT,
            anchor TEXT,
            price NUMERIC(10,2),                         -- blogger price (our cost) for our sites
            budget NUMERIC(10,2),                        -- max price for an outreach site
            note TEXT,
            status VARCHAR(20) NOT NULL DEFAULT 'planned', -- planned | to_outreach | in_outreach | not_possible | ordered | live | order_rejected
            outreach_request_id INT,
            order_db_id INT,
            order_ref VARCHAR(100),
            live_url TEXT,
            created_by INT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
    await query(`CREATE UNIQUE INDEX IF NOT EXISTS client_analyzer_items_uniq ON client_analyzer_items (project_id, domain)`);
    // v2: competitors entered by hand, which job is running, plan items with topics / NE post / packages
    // v3: analyses run by marketplace clients (Pro) – client_user_id set, NULL = our team's own projects
    for (const col of [`competitors_manual JSONB NOT NULL DEFAULT '[]'`, 'job VARCHAR(20)', 'client_user_id INT', 'marketplace VARCHAR(30)']) {
        await query(`ALTER TABLE client_analyzer_projects ADD COLUMN IF NOT EXISTS ${col}`);
    }
    for (const col of ['topic TEXT', 'post_url TEXT', 'package_code VARCHAR(40)', 'quantity INT', `details JSONB NOT NULL DEFAULT '{}'`]) {
        await query(`ALTER TABLE client_analyzer_items ADD COLUMN IF NOT EXISTS ${col}`);
    }
    // a run that was cut off by a restart is not "running" forever
    await query(`UPDATE client_analyzer_projects
                 SET status = CASE WHEN data ? 'client' THEN 'ready' ELSE 'failed' END, job = NULL,
                     error = 'The last run was interrupted – please run it again'
                 WHERE status = 'running' AND run_started_at < NOW() - INTERVAL '45 minutes'`); // a full content strategy can take ~10 min
})().catch(err => { ready = null; throw err; }));

// ─── Spend ──────────────────────────────────────────────────────────
const spentToday = async () => Number((await query(
    `SELECT COALESCE(SUM(cost_usd), 0) AS s FROM client_analyzer_usage WHERE created_at >= date_trunc('day', NOW()) AND payer = 'us'`
)).rows[0].s);

const logCost = (ctx, provider, endpoint, cost) => query(
    `INSERT INTO client_analyzer_usage (project_id, provider, endpoint, cost_usd, payer) VALUES ($1, $2, $3, $4, $5)`,
    [ctx.projectId, provider, endpoint, Number(cost) || 0, ctx.payer || 'us']
);

/** Run context. opts.payer: us | credits | own_keys; opts.creds (own keys): { d4s_login, d4s_password, openai } */
const newCtx = (projectId, opts = {}) => ({ projectId, cost: 0, payer: opts.payer || 'us', creds: opts.creds || null });
const hasAI = (ctx) => (ctx.creds ? !!ctx.creds.openai : configured().openai);

class CapReached extends Error {}

// ─── Providers ──────────────────────────────────────────────────────
/** DataForSEO live call → the task's result[0]; logs the real cost; throws a readable error */
const d4s = async (ctx, path, task) => {
    if (ctx.payer === 'us' && (await spentToday()) >= DAILY_CAP()) throw new CapReached(); // today's spend already includes this run's calls
    const own = ctx.creds;
    const auth = 'Basic ' + Buffer.from(own ? `${own.d4s_login}:${own.d4s_password}` : `${env('DATAFORSEO_LOGIN')}:${env('DATAFORSEO_PASSWORD')}`).toString('base64');
    const res = await fetch(`https://api.dataforseo.com/v3/${path}`, {
        method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' },
        body: JSON.stringify([task]), signal: AbortSignal.timeout(90000)
    });
    const j = await res.json().catch(() => ({}));
    const t = j.tasks?.[0];
    const cost = Number(t?.cost ?? j.cost ?? 0);
    if (cost) { ctx.cost += cost; await logCost(ctx, 'dataforseo', path.replace(/\/live$/, ''), cost); }
    if (res.status === 401 || j.status_code === 40100) throw new Error(own ? 'Your DataForSEO login is not valid – check your API keys' : 'DataForSEO login is not valid – check DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD');
    if (j.status_code === 40200 || j.status_code === 40210) throw new Error(own ? 'Your DataForSEO balance is too low – please top it up on dataforseo.com' : 'DataForSEO balance is too low – please top up');
    if (!t || t.status_code !== 20000) throw new Error(`DataForSEO ${path.split('/').slice(-2, -1)[0]}: ${t?.status_message || j.status_message || 'no answer'}`);
    return t.result?.[0] || null;
};

/** SerpApi: searches left this month (free call) */
const serpSearchesLeft = async () => {
    try {
        const r = await fetch(`https://serpapi.com/account.json?api_key=${encodeURIComponent(env('SERPAPI_KEY'))}`, { signal: AbortSignal.timeout(15000) });
        const j = await r.json();
        return Number(j.total_searches_left ?? j.plan_searches_left ?? 0);
    } catch { return 0; }
};

const serpSearch = async (ctx, keyword, country) => {
    const p = new URLSearchParams({ engine: 'google', q: keyword, gl: country.gl, hl: country.lang, num: '10', api_key: env('SERPAPI_KEY') });
    const r = await fetch(`https://serpapi.com/search.json?${p}`, { signal: AbortSignal.timeout(45000) });
    const j = await r.json().catch(() => ({}));
    await logCost(ctx, 'serpapi', 'google', 0);
    if (j.error) throw new Error(`SerpApi: ${j.error}`);
    return (j.organic_results || []).map(o => ({ domain: hostOf(o.link), position: Number(o.position) || 99 })).filter(o => o.domain);
};

/** OpenAI JSON answer; cost logged */
const ai = async (ctx, system, user, maxTokens = 2500) => {
    const body = { model: OPENAI_MODEL(), messages: [{ role: 'system', content: system }, { role: 'user', content: user }], response_format: { type: 'json_object' }, max_completion_tokens: maxTokens, reasoning_effort: 'low' };
    const call = () => fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST', headers: { Authorization: `Bearer ${ctx.creds ? ctx.creds.openai : env('OPENAI_API_KEY')}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(90000)
    });
    let res = await call();
    let data = await res.json().catch(() => ({}));
    if (res.status === 400 && /reasoning_effort/i.test(data?.error?.message || '')) { delete body.reasoning_effort; res = await call(); data = await res.json().catch(() => ({})); }
    if (!res.ok) throw new Error(`${ctx.creds ? 'Your OpenAI key: ' : 'OpenAI: '}${data?.error?.message || res.status}`);
    const cost = ((data.usage?.prompt_tokens || 0) * OPENAI_PRICE_IN() + (data.usage?.completion_tokens || 0) * OPENAI_PRICE_OUT()) / 1e6;
    ctx.cost += cost;
    await logCost(ctx, 'openai', OPENAI_MODEL(), cost);
    try { return JSON.parse(data.choices?.[0]?.message?.content || ''); } catch { return null; }
};

// ─── Our categories (for the AI to pick from) ───────────────────────
const categorySql = `COALESCE(NULLIF(TRIM(ns.category), ''), NULLIF(TRIM(ns.niche), ''))`;
const liveSiteSql = `ns.site_status = '1' AND (ns.delete_site IS NULL OR ns.delete_site = 0)`;
const ourCategories = async () => (await query(
    `SELECT (ARRAY_AGG(name ORDER BY c DESC))[1] AS name FROM (
        SELECT ${categorySql} AS name, LOWER(${categorySql}) AS key, COUNT(*) AS c FROM new_sites ns
        WHERE ${liveSiteSql} AND ${categorySql} IS NOT NULL GROUP BY 1, 2) t
     GROUP BY key ORDER BY SUM(c) DESC LIMIT 90`
)).rows.map(r => r.name);

// ─── The run ────────────────────────────────────────────────────────
const running = new Set();

const fullStep = new Map(); // projectId → 'Step 2 of 3 · ' while a full audit runs
const setProgress = (id, text) => query(`UPDATE client_analyzer_projects SET progress = $1, updated_at = NOW() WHERE id = $2`, [(fullStep.get(id) || '') + text, id]);

/**
 * Start a job in the background (caller already checked the cap):
 *   analysis – metrics, competitors, link gap, niche + anchors
 *   content  – TOFU / MOFU / BOFU content strategy
 *   plan     – suggested full link plan (GP, NE, PBN, PR) with topics, anchors and NE posts
 */
const startJob = async (projectId, kind = 'analysis', opts = {}) => {
    if (running.has(projectId)) return;
    running.add(projectId);
    await query(`UPDATE client_analyzer_projects SET status = 'running', job = $2, progress = 'Starting…', error = NULL, run_started_at = NOW(), updated_at = NOW() WHERE id = $1`, [projectId, kind]);
    const fn = kind === 'full' ? runFull : kind === 'content' ? runContent : kind === 'plan' ? runPlan : run;
    fn(projectId, opts)
        .then(() => opts.onDone?.())
        .catch(async (err) => {
            if (opts.onFail) await Promise.resolve(opts.onFail(err)).catch(e => console.error('[ClientAnalyzer] onFail', e.message));
            console.error(`[ClientAnalyzer] ${kind} failed`, projectId, err.message);
            const msg = err instanceof CapReached ? `Today's Client Analyzer budget ($${DAILY_CAP()}) is used up – try again tomorrow` : err.message.slice(0, 500);
            // a failed content / plan job keeps the analysis usable
            await query(`UPDATE client_analyzer_projects
                         SET status = CASE WHEN $3 <> 'analysis' AND data ? 'client' THEN 'ready' ELSE 'failed' END, job = NULL, progress = NULL,
                             error = $1, updated_at = NOW() WHERE id = $2`,
                [`${kind === 'full' ? 'Audit' : kind === 'content' ? 'Content strategy' : kind === 'plan' ? 'Suggested plan' : 'Analysis'} failed: ${msg}`, projectId, kind]).catch(() => {});
        })
        .finally(() => { running.delete(projectId); fullStep.delete(projectId); });
};
const startRun = (projectId, opts) => startJob(projectId, 'analysis', opts);

/** Merge keys into project.data, record the cost and finish the job */
const finishJob = async (projectId, patch, cost) => query(
    `UPDATE client_analyzer_projects
     SET status = 'ready', job = NULL, progress = NULL, error = NULL, data = data || $1::jsonb,
         last_cost = $2, total_cost = total_cost + $2, updated_at = NOW()
     WHERE id = $3`,
    [JSON.stringify(patch), cost, projectId]
);

const run = async (projectId, opts = {}) => {
    const p = (await query(`SELECT * FROM client_analyzer_projects WHERE id = $1`, [projectId])).rows[0];
    if (!p) return;
    const ctx = newCtx(projectId, opts);
    const country = COUNTRIES[p.country] || COUNTRIES.us;
    const D = p.client_domain;
    const notes = [];
    const data = { country: p.country, deep: p.deep };

    try {
        // 1. Client keywords, pages, traffic
        await setProgress(projectId, 'Reading the client’s Google keywords…');
        const ranked = await d4s(ctx, 'dataforseo_labs/google/ranked_keywords/live', {
            target: D, location_code: country.loc, language_code: country.lang, limit: 100,
            order_by: ['ranked_serp_element.serp_item.etv,desc']
        });
        const kwItems = ranked?.items || [];
        const org = ranked?.metrics?.organic || {};
        data.client = {
            domain: D, etv: round(num(org.etv)), keywords: num(org.count) ?? 0,
            top3: (num(org.pos_1) || 0) + (num(org.pos_2_3) || 0), top10: (num(org.pos_1) || 0) + (num(org.pos_2_3) || 0) + (num(org.pos_4_10) || 0)
        };
        data.top_keywords = kwItems.slice(0, 30).map(i => ({
            keyword: i.keyword_data?.keyword, volume: num(i.keyword_data?.keyword_info?.search_volume),
            position: num(i.ranked_serp_element?.serp_item?.rank_group), url: i.ranked_serp_element?.serp_item?.url,
            etv: round(num(i.ranked_serp_element?.serp_item?.etv))
        })).filter(k => k.keyword);
        const pages = new Map();
        for (const i of kwItems) {
            const s = i.ranked_serp_element?.serp_item;
            if (!s?.url) continue;
            const pg = pages.get(s.url) || { url: s.url, etv: 0, keywords: 0, top_keyword: i.keyword_data?.keyword };
            pg.etv += num(s.etv) || 0; pg.keywords++;
            pages.set(s.url, pg);
        }
        data.top_pages = [...pages.values()].sort((a, b) => b.etv - a.etv).slice(0, 10).map(pg => ({ ...pg, etv: round(pg.etv) }));
        if (!kwItems.length) notes.push('Google shows no rankings for this site in ' + country.name + ' yet – competitors come from the keywords you entered.');

        // 2. Competitors
        await setProgress(projectId, 'Finding competitors…');
        const userKeywords = (p.keywords || []).filter(Boolean);
        const searchWords = [...new Set([...userKeywords, ...data.top_keywords.filter(k => (k.volume || 0) >= 50).map(k => k.keyword)])].slice(0, SERP_KEYWORDS);
        let competitors = [];
        const provider = SERP_PROVIDER();
        // Competitors typed in by admin / manager win over any automatic search
        const manual = (p.competitors_manual || []).map(cleanDomain).filter(d => d && d !== D).slice(0, COMPETITORS);
        if (manual.length) {
            competitors = manual.map(d => ({ domain: d, appearances: null, avg_position: null, keywords: [], manual: true }));
            data.competitor_source = 'Entered by our team';
        }
        // A site that ranks: DataForSEO's "same keywords" competitors are far more accurate than 5 Google searches
        // (tested) – SerpApi (free) is used for new sites with no rankings, or when forced with CLIENT_ANALYZER_SERP_PROVIDER=serpapi
        if (!competitors.length && kwItems.length && provider !== 'serpapi') {
            const comp = await d4s(ctx, 'dataforseo_labs/google/competitors_domain/live', {
                target: D, location_code: country.loc, language_code: country.lang, limit: 20, exclude_top_domains: true
            });
            competitors = (comp?.items || [])
                .map(c => ({ domain: cleanDomain(c.domain), appearances: num(c.intersections), avg_position: round(num(c.avg_position), 1), keywords: [] }))
                .filter(c => c.domain && c.domain !== D && !c.domain.endsWith('.' + D) && !GIANT_RE.test(c.domain) && !JUNK_RE.test(c.domain))
                .slice(0, COMPETITORS);
            if (competitors.length) data.competitor_source = 'DataForSEO – sites ranking for the most of the same Google keywords';
        }
        const canSerp = !competitors.length && !ctx.creds && configured().serpapi && provider !== 'dataforseo' && searchWords.length > 0;
        if (canSerp && (await serpSearchesLeft()) >= searchWords.length) {
            const tally = new Map();
            for (const kw of searchWords) {
                const results = await serpSearch(ctx, kw, country);
                for (const r of results) {
                    if (r.domain === D || r.domain.endsWith('.' + D) || GIANT_RE.test(r.domain) || JUNK_RE.test(r.domain)) continue;
                    const t = tally.get(r.domain) || { domain: r.domain, appearances: 0, positions: [], keywords: [] };
                    if (!t.keywords.includes(kw)) { t.appearances++; t.positions.push(r.position); t.keywords.push(kw); }
                    tally.set(r.domain, t);
                }
            }
            competitors = [...tally.values()]
                .map(t => ({ domain: t.domain, appearances: t.appearances, avg_position: round(t.positions.reduce((a, b) => a + b, 0) / t.positions.length, 1), keywords: t.keywords }))
                .sort((a, b) => b.appearances - a.appearances || a.avg_position - b.avg_position)
                .slice(0, COMPETITORS);
            data.competitor_source = 'Google results (SerpApi, free) for: ' + searchWords.join(', ');
        }
        if (!competitors.length) notes.push('No competitors found – add a few main keywords for this client (Edit) and refresh.');

        // 3. Strength + traffic of client and competitors (1 call each)
        await setProgress(projectId, 'Checking authority and traffic…');
        const all = [D, ...competitors.map(c => c.domain)];
        const summary = await d4s(ctx, 'backlinks/bulk_pages_summary/live', { targets: all, rank_scale: 'one_hundred' });
        const sMap = new Map((summary?.items || []).map(i => [cleanDomain(i.url), i]));
        const traffic = await d4s(ctx, 'dataforseo_labs/google/bulk_traffic_estimation/live', { targets: all, location_code: country.loc, language_code: country.lang });
        const tMap = new Map((traffic?.items || []).map(i => [cleanDomain(i.target), i.metrics?.organic || {}]));
        const strength = (d) => {
            const s = sMap.get(d) || {}; const t = tMap.get(d) || {};
            return { authority: num(s.main_domain_rank ?? s.rank), backlinks: num(s.backlinks), referring_domains: num(s.referring_main_domains ?? s.referring_domains), spam_score: num(s.backlinks_spam_score), etv: round(num(t.etv)), keywords_total: num(t.count) };
        };
        Object.assign(data.client, strength(D));
        data.competitors = competitors.map(c => ({ ...c, ...strength(c.domain) }));

        // 4. Link gap: sites linking to competitors but not to the client
        const gap = new Map();
        const addGap = (domain, compDomain, linkRank) => {
            const d = cleanDomain(domain);
            if (!d || d === D || all.includes(d) || GIANT_RE.test(d) || JUNK_RE.test(d)) return;
            const g = gap.get(d) || { domain: d, linked_to: [], link_rank: 0 };
            if (!g.linked_to.includes(compDomain)) g.linked_to.push(compDomain);
            g.link_rank = Math.max(g.link_rank, num(linkRank) || 0);
            gap.set(d, g);
        };
        if (competitors.length) {
            await setProgress(projectId, 'Finding sites that link to competitors but not to the client…');
            const targets = Object.fromEntries(competitors.map((c, i) => [String(i + 1), c.domain]));
            const inter = await d4s(ctx, 'backlinks/domain_intersection/live', {
                targets, exclude_targets: [D], limit: GAP_LIMIT, rank_scale: 'one_hundred', intersection_mode: 'partial'
            });
            data.gap_total = num(inter?.total_count) || 0;
            for (const item of inter?.items || []) {
                for (const [k, v] of Object.entries(item.domain_intersection || {})) {
                    if (v && targets[k]) addGap(v.target, targets[k], v.rank);
                }
            }
            if (p.deep) {
                for (const c of competitors) {
                    await setProgress(projectId, `Deep mode: all linking sites of ${c.domain}…`);
                    const one = await d4s(ctx, 'backlinks/domain_intersection/live', {
                        targets: { 1: c.domain }, exclude_targets: [D], limit: DEEP_PER_COMPETITOR, rank_scale: 'one_hundred', order_by: ['1.rank,desc']
                    });
                    for (const item of one?.items || []) { const v = item.domain_intersection?.['1']; if (v) addGap(v.target, c.domain, v.rank); }
                }
            }
            // real authority of the best gap sites (1 call)
            const best = [...gap.values()].sort((a, b) => b.linked_to.length - a.linked_to.length || b.link_rank - a.link_rank).slice(0, GAP_RANKED);
            if (best.length) {
                await setProgress(projectId, 'Checking the authority of the link-gap sites…');
                const ranks = await d4s(ctx, 'backlinks/bulk_ranks/live', { targets: best.map(g => g.domain), rank_scale: 'one_hundred' });
                for (const r of ranks?.items || []) { const g = gap.get(cleanDomain(r.target)); if (g) g.authority = num(r.rank); }
            }
        }
        data.gap = [...gap.values()]
            .filter(g => !(g.authority !== undefined && g.authority !== null && g.authority < 5)) // near-zero authority = junk / spam
            .sort((a, b) => b.linked_to.length - a.linked_to.length || (b.authority ?? -1) - (a.authority ?? -1) || b.link_rank - a.link_rank)
            .slice(0, 1000)
            .map(g => ({ domain: g.domain, linked_to: g.linked_to, authority: g.authority ?? null }));

        // 5. Category, niche words and anchors (AI)
        data.ai = null;
        if (hasAI(ctx)) {
            await setProgress(projectId, 'Choosing the niche and anchors…');
            const home = await getPage(`https://${D}/`).catch(() => ({ status: 'failed' }));
            const cats = await ourCategories();
            const targets = [`https://${D}/`, ...data.top_pages.map(pg => pg.url).filter(u => hostOf(u) === D && !/^https?:\/\/[^/]+\/?$/.test(u))].slice(0, 5);
            const answer = await ai(ctx,
                `You are an SEO link-building strategist. Answer ONLY with JSON:
{"brand":"brand name","summary":"1-2 sentences: what the business does and for whom","category":"one category copied EXACTLY from the list, or empty","niche_keywords":["3-6 short topic words for finding relevant blogs"],"targets":[{"url":"one of the given target URLs","anchors":[{"text":"anchor","type":"branded|exact|partial|generic|url"}]}]}
Rules: 4-5 anchors per target, a natural mix (mostly branded/partial/generic, at most one exact-match). Anchors short (1-5 words), in the site's language. Use only the given target URLs.`,
                `Client: ${D}\nCountry: ${country.name}\nHomepage title: ${home.title || '-'}\nHomepage heading: ${home.h1 || '-'}\nHomepage text: ${String(home.body_text || '').slice(0, 1500)}\n` +
                `Top keywords: ${data.top_keywords.slice(0, 15).map(k => k.keyword).join(', ') || (p.keywords || []).join(', ') || '-'}\n` +
                `Target URLs:\n${targets.join('\n')}\n\nCategory list:\n${cats.join(' | ')}`
            ).catch(err => { notes.push('AI suggestions failed: ' + err.message); return null; });
            if (answer) {
                const cat = cats.find(c => c.toLowerCase() === String(answer.category || '').trim().toLowerCase()) || '';
                data.ai = {
                    brand: String(answer.brand || '').slice(0, 100), summary: String(answer.summary || '').slice(0, 500), category: cat,
                    niche_keywords: (Array.isArray(answer.niche_keywords) ? answer.niche_keywords : []).map(s => String(s).trim().slice(0, 40)).filter(Boolean).slice(0, 6),
                    targets: (Array.isArray(answer.targets) ? answer.targets : []).filter(t => targets.includes(t?.url)).map(t => ({
                        url: t.url,
                        anchors: (Array.isArray(t.anchors) ? t.anchors : []).map(a => ({ text: String(a?.text || '').trim().slice(0, 120), type: String(a?.type || '').slice(0, 10) })).filter(a => a.text).slice(0, 6)
                    }))
                };
            }
        } else notes.push('OpenAI key missing – no niche or anchor suggestions.');

        // 6. Which of our matching sites already link to the client (so we never sell a link they already have)
        await setProgress(projectId, 'Checking which of our sites already link to the client…');
        const candidates = (await suggestSites({ ...p, data }, { limit: 500 })).map(s => s.domain);
        if (candidates.length) data.client_linked = await checkClientLinks(ctx, D, candidates);
    } catch (err) {
        if (!(err instanceof CapReached)) throw err;
        notes.push(`Stopped early: today's Client Analyzer budget ($${DAILY_CAP()}) was reached – some sections are missing.`);
    }

    data.notes = notes;
    data.run_cost = round(ctx.cost, 4);
    await query(
        `UPDATE client_analyzer_projects
         SET status = 'ready', job = NULL, progress = NULL, error = NULL,
             -- a refresh keeps the content strategy and suggested plan made earlier
             data = jsonb_strip_nulls(jsonb_build_object('content', data->'content', 'plan_suggestion', data->'plan_suggestion', 'content_settings', data->'content_settings')) || $1::jsonb,
             last_cost = $2, total_cost = total_cost + $2,
             analyzed_at = NOW(), updated_at = NOW()
         WHERE id = $3`,
        [JSON.stringify(data), ctx.cost, projectId]
    );
};

// ─── Does the client already have a link from these sites? ─────────
/**
 * DataForSEO: which of `domains` already link to the client (one call per 500 domains, ≈ $0.024 each).
 * Returns { domains: [...], checked, at } – stored in data.client_linked.
 */
const checkClientLinks = async (ctx, clientDomain, domains) => {
    const list = [...new Set(domains.filter(Boolean))].slice(0, 1000);
    const found = new Set();
    for (let i = 0; i < list.length; i += 500) {
        const r = await d4s(ctx, 'backlinks/referring_domains/live', {
            target: clientDomain, limit: 1000, backlinks_status_type: 'live', filters: ['domain', 'in', list.slice(i, i + 500)]
        });
        for (const it of r?.items || []) { const d = cleanDomain(it.domain); if (d) found.add(d); }
    }
    return { domains: [...found], checked: list.length, at: new Date().toISOString() };
};

/** Our own orders: sites where we already delivered a live link to this client (free – our database) */
const ourDeliveredSites = async (clientDomain) => new Set((await query(
    `SELECT DISTINCT d.new_site_id FROM new_order_process_details d
     JOIN new_order_processes p ON p.id = d.new_order_process_id
     JOIN new_orders o ON o.id = p.new_order_id
     WHERE d.status = 8 AND (d.url ILIKE $1 OR o.client_website ILIKE $1)`,
    [`%${clientDomain}%`]
).catch(() => ({ rows: [] }))).rows.map(r => Number(r.new_site_id)));

// ─── Content strategy v2 – the content-strategist skill, powered by real data (utils/contentStrategy.js) ──
const text = (v, max = 400) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const runContent = async (projectId, opts = {}) => {
    const p = (await query(`SELECT * FROM client_analyzer_projects WHERE id = $1`, [projectId])).rows[0];
    if (!p?.data?.client) throw new Error('Run the analysis first');
    const ctx = newCtx(projectId, opts);
    if (!hasAI(ctx)) throw new Error('OpenAI key missing');
    const content = await require('./contentStrategy').run({
        p, ctx, country: COUNTRIES[p.country] || COUNTRIES.us,
        helpers: {
            d4s, ai, setProgress, getPage, cleanDomain, CapReached,
            // research saved for 24 h (re-used by a rebuild / retry; a new analysis Refresh clears it)
            saveCache: (obj) => query(`UPDATE client_analyzer_projects SET data = data || $1::jsonb WHERE id = $2`, [JSON.stringify({ content_cache: obj }), projectId])
        },
        settings: p.data?.content_settings || {}
    });
    content.cost = round(ctx.cost, 4);
    await finishJob(projectId, { content }, ctx.cost);
};

// ─── Suggested full link plan (GP + NE + PBN + PR) ──────────────────
const LEVELS = {
    // pbn = package code + number of links (PBN is priced per link); pr = press release package
    low: { label: 'Low competition', gp: 5, ne: 3, pbn: 'pbn-budget', pbnQty: 5, pr: 'pr-popular' },
    medium: { label: 'Medium competition', gp: 8, ne: 5, pbn: 'pbn-advanced', pbnQty: 5, pr: 'pr-popular' },
    high: { label: 'High competition', gp: 12, ne: 8, pbn: 'pbn-premium', pbnQty: 10, pr: 'pr-authority' },
    very_high: { label: 'Very high competition', gp: 15, ne: 10, pbn: 'pbn-premium', pbnQty: 20, pr: 'pr-ultimate' }
};

/** Best existing post on one of our sites for a Niche Edit (from the sitemap index + reading the posts) */
const bestPost = async (siteId, words, clientDomain) => {
    const { scorePosts } = require('./postScore');
    const ws = [...new Set(words.join(' ').toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 3))].slice(0, 8);
    if (!ws.length) return null;
    const params = [siteId];
    const conds = ws.map(w => { params.push(`% ${w}%`); return `(' ' || sp.search_text) LIKE $${params.length}`; });
    const rows = (await query(
        `SELECT sp.url, sp.title, ${conds.map(c => `(CASE WHEN ${c} THEN 1 ELSE 0 END)`).join(' + ')} AS hits
         FROM site_posts sp WHERE sp.site_id = $1 AND (${conds.join(' OR ')})
         ORDER BY hits DESC, sp.lastmod DESC NULLS LAST LIMIT 8`, params
    ).catch(() => ({ rows: [] }))).rows;
    if (!rows.length) return null;
    const scored = await scorePosts(ws, rows.map(r => r.url), { clientDomain }).catch(() => []);
    const best = rows.map((r, i) => ({ url: r.url, title: r.title, hits: Number(r.hits), score: scored[i]?.score ?? null, links_to_client: scored[i]?.links_to_client ?? null }))
        .filter(x => x.links_to_client !== true && (x.score === null || x.score >= 25)) // a weak topic match is worse than letting the team choose
        .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.hits - a.hits)[0];
    return best || null;
};

const runPlan = async (projectId, opts = {}) => {
    const p = (await query(`SELECT * FROM client_analyzer_projects WHERE id = $1`, [projectId])).rows[0];
    if (!p?.data?.client) throw new Error('Run the analysis first');
    const ctx = newCtx(projectId, opts);
    const data = p.data;
    const D = p.client_domain;
    const pkgs = require('./packages');

    // How hard is it? Authority and referring-domain gap to the competitors
    const comps = data.competitors || [];
    const avg = (k) => { const v = comps.map(c => c[k]).filter(x => x !== null && x !== undefined); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const authGap = (avg('authority') ?? data.client.authority ?? 0) - (data.client.authority ?? 0);
    const rdGap = (avg('referring_domains') ?? 0) - (data.client.referring_domains ?? 0);
    const level = authGap >= 30 || rdGap >= 20000 ? 'very_high' : authGap >= 15 || rdGap >= 2000 ? 'high' : authGap >= 5 || rdGap >= 300 ? 'medium' : 'low';
    const L = LEVELS[level];

    // Projects analysed before this check existed: check now (≈ $0.024)
    const patch = {};
    if (!data.client_linked) {
        await setProgress(projectId, 'Checking which of our sites already link to the client…');
        const cands = (await suggestSites(p, { limit: 500 })).map(s => s.domain);
        if (cands.length) data.client_linked = patch.client_linked = await checkClientLinks(ctx, D, cands);
    }
    await setProgress(projectId, 'Picking the best of our sites…');
    const sug = (await suggestSites({ ...p, data }, { limit: 300 })).filter(s => !s.already_links);
    const gp = sug.filter(s => s.gp_price).slice(0, L.gp);
    const used = new Set(gp.map(s => s.site_id));
    const ne = sug.filter(s => s.ne_price && !used.has(s.site_id)).slice(0, L.ne);

    // Link targets: the AI's target pages (homepage + top pages) with their main keyword
    const targets = (data.ai?.targets?.length ? data.ai.targets : [{ url: `https://${D}/`, anchors: [] }]).map(t => {
        const pg = (data.top_pages || []).find(x => x.url === t.url);
        return { url: t.url, keyword: pg?.top_keyword || data.ai?.brand || D, anchors: (t.anchors || []).map(a => a.text) };
    });
    const pick = (i) => targets[i % targets.length];

    // Niche Edits need an existing post on the site that fits the target's topic
    const neRows = [];
    for (let i = 0; i < ne.length; i++) {
        await setProgress(projectId, `Finding the best post for a Niche Edit on ${ne[i].domain}…`);
        const t = pick(i + gp.length);
        const post = await bestPost(ne[i].site_id, [t.keyword, ...(data.ai?.niche_keywords || [])], D).catch(() => null);
        neRows.push({ site: ne[i], target: t, post });
    }

    const active = (x) => (x && x.active ? x : null);
    const pbn = active(await pkgs.get(L.pbn));
    const pr = active(await pkgs.get(L.pr));
    const pbnLinks = pbn ? (pbn.per_link ? L.pbnQty : pbn.links) : 0;

    // Topics + anchors (AI)
    let answer = null;
    if (hasAI(ctx)) {
        await setProgress(projectId, 'Writing article topics and anchors…');
        answer = await ai(ctx,
            `You are an SEO link-building strategist. Write the details of a link plan. Answer ONLY with JSON:
{"gp":[{"domain":"site","target_url":"one of the targets","anchor":"anchor text","title":"guest post title that fits BOTH the site's niche and the client's topic"}],
"ne":[{"domain":"site","target_url":"one of the targets","anchor":"anchor text"}],
"pbn":{"topics":["${pbn ? Math.min(pbnLinks, 10) : 5} article topics for the PBN posts"],"anchors":["5-8 anchors to rotate"]},
"pr":{"headline":"press release headline","angle":"1-2 sentences: the news angle","anchor":"branded anchor"},
"why":"3-4 sentences: why this mix of guest posts, niche edits, PBN and press release fits this client now"}
Write exactly ${gp.length} "gp" entries (one for EVERY guest-post site listed, same order, domain exactly as written) and exactly ${neRows.length} "ne" entries (one per niche-edit site). Every guest post gets its own title – never leave one out.
Anchor rules for the whole plan: about 40% branded (brand / domain), 30% partial match, 20% generic ("learn more", "this guide"), at most 10% exact match. Never repeat the same anchor more than twice. Spread the links across the target pages, most to the pages with the most traffic potential. For a niche edit the anchor must fit naturally into the given post.`,
            `Client: ${D} – brand "${data.ai?.brand || D}" – ${data.ai?.summary || ''}\nCategory: ${data.ai?.category || '-'}\n` +
            `Targets:\n${targets.map(t => `- ${t.url} (main keyword: ${t.keyword}; anchor ideas: ${t.anchors.join(', ') || '-'})`).join('\n')}\n\n` +
            `Guest posts on:\n${gp.map((s, i) => `- ${s.domain} (category ${s.category || '-'}) → suggested target ${pick(i).url}`).join('\n') || '-'}\n\n` +
            `Niche edits on:\n${neRows.map(r => `- ${r.site.domain} → suggested target ${r.target.url}; post: ${r.post ? `${r.post.title || ''} ${r.post.url}` : 'team will pick a post'}`).join('\n') || '-'}\n\n` +
            `PBN package: ${pbn ? `${pbn.name} (${pbnLinks} links)` : '-'}\nPress release: ${pr ? pr.name : '-'}`,
            7000
        ).catch(() => null);
    }
    const okTarget = (u, fb) => (targets.some(t => t.url === u) ? u : fb);
    // the AI may write a domain a little differently (www., https://, capitals) – match on the bare domain,
    // and fall back to the same position in the list, so no guest post loses its topic / anchor
    const bare = (d) => String(d || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    const byDomain = (list, rows, domOf) => {
        const m = new Map((list || []).map(x => [bare(x?.domain), x]));
        return rows.map((r, i) => m.get(bare(domOf(r))) || (list || [])[i] || {});
    };
    const gpAi = byDomain(answer?.gp, gp, s => s.domain);
    const neAi = byDomain(answer?.ne, neRows, r => r.site.domain);
    const brand = data.ai?.brand || D;

    const plan = {
        generated_at: new Date().toISOString(), level, level_label: L.label,
        reason: `Competitors average authority ${round(avg('authority'), 0) ?? '?'} vs the client's ${data.client.authority ?? '?'}, and about ${round(avg('referring_domains'), 0) ?? '?'} referring domains vs ${data.client.referring_domains ?? '?'}.`,
        why: text(answer?.why, 800),
        gp: gp.map((s, i) => {
            const a = gpAi[i];
            const t = okTarget(a.target_url, pick(i).url);
            return { site_id: s.site_id, domain: s.domain, dr: s.dr, traffic: s.traffic, price: s.gp_price, target_url: t, anchor: text(a.anchor, 120) || pick(i).anchors[0] || brand, title: text(a.title, 160), reasons: s.reasons };
        }),
        ne: neRows.map((r, i) => {
            const a = neAi[i];
            return { site_id: r.site.site_id, domain: r.site.domain, dr: r.site.dr, traffic: r.site.traffic, price: r.site.ne_price, target_url: okTarget(a.target_url, r.target.url), anchor: text(a.anchor, 120) || r.target.anchors[1] || brand, post_url: r.post?.url || null, post_title: r.post?.title || null, post_score: r.post?.score ?? null, reasons: r.site.reasons };
        }),
        packages: [
            pbn && { code: pbn.code, name: pbn.name, category: pbn.category_name, price: pbn.price, quantity: pbn.per_link ? L.pbnQty : 1, links: pbnLinks, target_url: targets[0].url,
                topics: (answer?.pbn?.topics || []).map(t => text(t, 160)).filter(Boolean).slice(0, 10), anchors: (answer?.pbn?.anchors || []).map(t => text(t, 80)).filter(Boolean).slice(0, 8) },
            pr && { code: pr.code, name: pr.name, category: pr.category_name, price: pr.price, quantity: 1, links: pr.links, target_url: `https://${D}/`,
                headline: text(answer?.pr?.headline, 200), angle: text(answer?.pr?.angle, 400), anchors: [text(answer?.pr?.anchor, 80) || brand] }
        ].filter(Boolean),
        notes: [
            gp.length < L.gp ? `Only ${gp.length} of our sites fit for guest posts (wanted ${L.gp}) – add more from the Link gap via outreach.` : null,
            ne.length < L.ne ? `Only ${ne.length} of our sites fit for niche edits (wanted ${L.ne}).` : null,
            neRows.some(r => !r.post) ? 'Some niche edits have no matching post found yet – the team picks the post when ordering.' : null
        ].filter(Boolean)
    };
    plan.totals = {
        gp: plan.gp.reduce((a, x) => a + (x.price || 0), 0), ne: plan.ne.reduce((a, x) => a + (x.price || 0), 0),
        packages: plan.packages.reduce((a, x) => a + x.price * x.quantity, 0)
    };
    plan.totals.all = plan.totals.gp + plan.totals.ne + plan.totals.packages;
    plan.cost = round(ctx.cost, 4);
    await finishJob(projectId, { ...patch, plan_suggestion: plan }, ctx.cost);
};

/**
 * Full audit (marketplace): analysis → content strategy → link plan in one job. A step that fails stops the audit
 * (the caller refunds credits); results of the steps that finished stay.
 */
const runFull = async (projectId, opts = {}) => {
    const step = async (n, label) => {
        fullStep.set(projectId, `Step ${n} of 3 · `);
        await query(`UPDATE client_analyzer_projects SET status = 'running', job = 'full', progress = $2, error = NULL, updated_at = NOW() WHERE id = $1`, [projectId, `Step ${n} of 3 · ${label}`]);
    };
    await step(1, 'Analyzing the website…');
    await run(projectId, opts);
    const p = (await query(`SELECT data FROM client_analyzer_projects WHERE id = $1`, [projectId])).rows[0];
    if (!p?.data?.client) throw new Error('The website could not be analyzed');
    await step(2, 'Building the content strategy…');
    await runContent(projectId, opts);
    await step(3, 'Building the link plan…');
    await runPlan(projectId, opts);
};

// ─── Our sites: which fit the client (free, live from the database) ──
const priceNum = (col) => {
    const c = `REGEXP_REPLACE(COALESCE(${col}::text, ''), '[^0-9.]', '', 'g')`;
    return `(CASE WHEN ${c} ~ '^[0-9]+(\\.[0-9]+)?$' AND ${c}::numeric > 0 THEN ${c}::numeric END)`;
};
const keySql = `LOWER(REGEXP_REPLACE(REGEXP_REPLACE(REGEXP_REPLACE(TRIM(ns.root_domain), '^https?://', '', 'i'), '^www\\.', '', 'i'), '/.*$', ''))`;
const trafficSql = `(CASE WHEN ns.traffic_source::text ~ '^[0-9]+(\\.[0-9]+)?$' THEN ns.traffic_source::numeric ELSE COALESCE(ns.traffic, 0) END)`;

/** Our approved sites by domain key (for the gap list "we have it" badge) */
const ourSitesByDomain = async (domains) => {
    if (!domains.length) return new Map();
    const { activeSiteSql } = require('./bloggerStatus');
    const rows = (await query(
        `SELECT DISTINCT ON (${keySql}) ${keySql} AS key, ns.id, ${priceNum('ns.gp_price')} AS gp, ${priceNum('ns.niche_edit_price')} AS ne, ns.dr, ns.da
         FROM new_sites ns WHERE ${liveSiteSql} AND ${activeSiteSql('ns')} AND ${keySql} = ANY($1::text[])
         ORDER BY ${keySql}, ns.id DESC`, [domains]
    )).rows;
    return new Map(rows.map(r => [r.key, { site_id: Number(r.id), gp: num(r.gp), ne: num(r.ne), dr: num(r.dr), da: num(r.da) }]));
};

/** Suggested sites from our inventory for a project (scored; best first) */
const suggestSites = async (project, { limit = 60 } = {}) => {
    const { activeSiteSql } = require('./bloggerStatus');
    const data = project.data || {};
    const category = data.ai?.category || '';
    const words = (data.ai?.niche_keywords || []).filter(w => w.length >= 3).slice(0, 6);
    const gap = new Map((data.gap || []).map(g => [g.domain, g]));
    const exclude = [project.client_domain, ...(data.competitors || []).map(c => c.domain)];
    const params = [category, words.map(w => `%${w}%`), [...gap.keys()].slice(0, 1000), exclude];
    const rows = (await query(
        `SELECT * FROM (
           SELECT DISTINCT ON (${keySql}) ${keySql} AS key, ns.id, ns.root_domain, ns.da, ns.dr, ${trafficSql} AS traffic,
                  ${priceNum('ns.gp_price')} AS gp, ${priceNum('ns.niche_edit_price')} AS ne,
                  ${categorySql} AS category, ns.website_niche, ns.country_source,
                  (LOWER(${categorySql}) = LOWER($1) AND $1 <> '') AS cat_match,
                  (COALESCE(ns.website_niche, '') || ' ' || COALESCE(ns.niche, '') ILIKE ANY($2::text[])) AS niche_match
           FROM new_sites ns
           WHERE ${liveSiteSql} AND ${activeSiteSql('ns')}
             AND (${priceNum('ns.gp_price')} IS NOT NULL OR ${priceNum('ns.niche_edit_price')} IS NOT NULL)
             AND ((LOWER(${categorySql}) = LOWER($1) AND $1 <> '')
                  OR (COALESCE(ns.website_niche, '') || ' ' || COALESCE(ns.niche, '') ILIKE ANY($2::text[]))
                  OR ${keySql} = ANY($3::text[]))
             AND NOT (${keySql} = ANY($4::text[]))
           ORDER BY ${keySql}, ns.id DESC) t
         LIMIT 1500`, params
    )).rows;
    const countryName = (COUNTRIES[project.country] || {}).name || '';
    const linked = new Set(data.client_linked?.domains || []);
    const delivered = await ourDeliveredSites(project.client_domain);
    const all = rows.map(r => {
        const g = gap.get(r.key);
        const dr = num(r.dr) || 0; const traffic = num(r.traffic) || 0;
        const countryMatch = countryName && String(r.country_source || '').toLowerCase().includes(countryName.toLowerCase());
        const reasons = [];
        let score = Math.min(dr, 90) / 3 + Math.log10(traffic + 1) * 5;
        if (g) { score += 40 + 10 * g.linked_to.length; reasons.push(`Links to ${g.linked_to.length} competitor${g.linked_to.length > 1 ? 's' : ''}`); }
        if (r.cat_match) { score += 25; reasons.push('Same category'); } else if (r.niche_match) { score += 15; reasons.push('Related niche'); }
        if (countryMatch) { score += 8; reasons.push(`${countryName} traffic`); }
        // already links to the client → last in the list, never in a suggested plan
        const already = delivered.has(Number(r.id)) ? 'our_order' : linked.has(r.key) ? 'found' : null;
        if (already) score -= 1000;
        return {
            already_links: already,
            site_id: Number(r.id), domain: r.key, da: num(r.da), dr: num(r.dr), traffic: num(r.traffic), gp_price: num(r.gp), ne_price: num(r.ne),
            category: r.category, country: r.country_source, score: round(score, 1), reasons, competitor_linker: !!g
        };
    }).sort((a, b) => b.score - a.score)
        // the best `limit` new sites, then the ones that already link to the client (shown, marked, never suggested)
        .reduce((acc, s) => { if (s.already_links) acc.linked.push(s); else if (acc.fresh.length < limit) acc.fresh.push(s); return acc; }, { fresh: [], linked: [] });
    return [...all.fresh, ...all.linked.slice(0, 50)];
};

module.exports = {
    ensureSchema, configured, spentToday, startRun, startJob, suggestSites, ourSitesByDomain, cleanDomain,
    COUNTRIES, ESTIMATE, DAILY_CAP, isRunning: (id) => running.has(id)
};
