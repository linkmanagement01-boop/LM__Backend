/**
 * SEO Analyzer for marketplace clients (Pro only) – the Client Analyzer, run by the client on their own website.
 *
 * Same engine as the admin Client Analyzer (utils/clientAnalyzer.js, utils/contentStrategy.js); a client's projects
 * have client_user_id set and only that client sees them. What the client gets: overview, competitors, link gap,
 * matching marketplace sites, the content strategy (+ Excel) and a link plan – all from one "full audit" run
 * (analysis → content strategy → link plan). Not shown: our costs, the daily budget, blogger
 * prices, the team's link plan / outreach / orders.
 *
 * Every run is paid one of two ways (utils/analyzerBilling.js): the client's own DataForSEO + OpenAI keys (free from
 * us), or credits – one price per full audit taken from the wallet, refunded in full if any step fails.
 * Neither counts toward the team's daily Client Analyzer budget.
 */
const { query } = require('../config/database');
const ca = require('../utils/clientAnalyzer');
const plans = require('../utils/marketplacePlan');
const billing = require('../utils/analyzerBilling');
const mp = require('../utils/marketplace');

const bad = (res, message, code = 400) => res.status(code).json({ error: 'Validation Error', message });
const text = (v, max = 255) => String(v ?? '').trim().slice(0, max);
const MAX_PROJECTS = 50;

let lastSweep = 0;

/** Every analyzer route: Pro clients only (the page shows Free clients a locked preview) */
const requirePro = async (req, res, next) => {
    try {
        if (!(await plans.isPro(req.client.id))) {
            return res.status(403).json({ error: 'Pro Required', code: 'pro_required', message: 'The SEO Analyzer is part of Pro' });
        }
        await ca.ensureSchema();
        await billing.ensureSchema();
        if (Date.now() - lastSweep > 5 * 60 * 1000) { lastSweep = Date.now(); billing.refundInterrupted(ca.isRunning).catch(e => console.error('[Analyzer] refund sweep', e.message)); }
        next();
    } catch (error) { next(error); }
};

/** The client's own project (never another client's or one of ours) */
const ownProject = async (req) => (await query(
    `SELECT * FROM client_analyzer_projects WHERE id = $1 AND client_user_id = $2`,
    [parseInt(req.params.id) || 0, req.client.id]
)).rows[0];

/** Our internal messages (keys, budget, costs) → words for a client */
const clientMessage = (msg) => {
    if (!msg) return msg;
    if (/Your (DataForSEO|OpenAI)/.test(msg)) return msg; // about the client's own keys
    if (/budget|DataForSEO|OpenAI|OPENAI|DATAFORSEO|\$\d/.test(msg)) {
        return /budget/i.test(msg) ? 'The analyzer has reached its limit for today – please try again tomorrow.' : 'The analyzer is not available right now – please try again later or contact support.';
    }
    return msg;
};

/** Progress lines are written for our team ("the client's …") – the client reads them as "your …" */
const clientWords = (t) => (t ? String(t)
    .replace(/and the client doesn['’]t/g, 'and you don’t')
    .replace(/the client already ranks/g, 'you already rank')
    .replace(/the client['’]s/g, 'your')
    .replace(/the client/g, 'you') : t);

const projectRow = (p) => ({
    id: p.id, name: p.name, client_domain: p.client_domain, country: p.country, keywords: p.keywords || [],
    competitors_manual: p.competitors_manual || [], deep: !!p.deep,
    status: ca.isRunning(p.id) ? 'running' : p.status, job: p.job || null, progress: clientWords(p.progress),
    error: clientMessage(p.error), analyzed_at: p.analyzed_at, created_at: p.created_at, updated_at: p.updated_at
});

const PAY = ['keys', 'credits'];

/** Can a run start now? → message for the client, or null. payWith: keys | credits */
const cannotRun = async (req, kind, payWith) => {
    if (!PAY.includes(payWith)) return 'Choose how to pay for this run: your own API keys or credits';
    if (payWith === 'keys' && !(await billing.getCreds(req.client.id))) return 'Add your DataForSEO and OpenAI keys first (API keys & credits), or pay with credits';
    if (payWith === 'credits') {
        const c = ca.configured();
        if (!c.dataforseo || !c.openai) return 'Paying with credits is not available right now – please use your own API keys or try again later.';
    }
    // one job at a time per client
    const mine = (await query(`SELECT id FROM client_analyzer_projects WHERE client_user_id = $1`, [req.client.id])).rows;
    if (mine.some(r => ca.isRunning(r.id))) return 'One of your analyses is still running – please wait until it has finished.';
    return null;
};

/**
 * Start the full audit (analysis → content strategy → link plan) paid the chosen way.
 * Credits: charged first (throws when the wallet is short), refunded in full if any step fails.
 */
const startAudit = async (req, p, payWith) => {
    const log = { clientId: req.client.id, projectId: p.id, domain: p.client_domain, payWith };
    if (payWith === 'keys') {
        const runId = await billing.startRunLog(log);
        return ca.startJob(p.id, 'full', {
            payer: 'own_keys', creds: await billing.getCreds(req.client.id),
            onDone: () => billing.finishRun(runId, 'done'),
            onFail: (err) => billing.finishRun(runId, 'failed', err?.message)
        });
    }
    const chargeId = await billing.charge(req.client.id, p.id, 'audit', p.client_domain);
    const runId = await billing.startRunLog({ ...log, chargeId, price: (await billing.getPrices()).audit });
    return ca.startJob(p.id, 'full', {
        payer: 'credits',
        onDone: async () => { await billing.markUsed(chargeId).catch(e => console.error('[Analyzer] markUsed', e.message)); await billing.finishRun(runId, 'done'); },
        onFail: async (err) => { await billing.refund(chargeId, err?.message); await billing.finishRun(runId, 'failed', err?.message); }
    });
};
const paidNote = async (payWith) => (payWith === 'credits' ? ` – $${(await billing.getPrices()).audit.toFixed(2)} paid from your wallet` : ' – on your own API keys');
const AUDIT_STARTED = 'about 15 minutes, you can leave this page';

/** Content-plan settings sent with the audit (posts per month 2–20, months 1–12, services, topics to avoid) */
const contentSettings = (b, old = {}) => {
    const txt = (v) => String(v || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 1500);
    const s = {
        posts_per_month: Math.min(20, Math.max(2, parseInt(b.posts_per_month ?? old.posts_per_month) || 10)),
        months: Math.min(12, Math.max(1, parseInt(b.months ?? old.months) || 6)),
        services: b.services !== undefined ? txt(b.services) : (old.services || ''),
        exclude: b.exclude !== undefined ? txt(b.exclude) : (old.exclude || '')
    };
    return s;
};
const payError = (res, err) => (err.statusCode === 400 ? res.status(400).json({ error: 'Validation Error', code: err.code || null, message: err.message }) : null);

const cleanKeywords = (raw) => (Array.isArray(raw) ? raw : String(raw || '').split(/[\n,]/))
    .map(k => text(k, 80)).filter(Boolean).filter((k, i, a) => a.indexOf(k) === i).slice(0, 5);
const cleanCompetitors = (raw, own) => (Array.isArray(raw) ? raw : String(raw || '').split(/[\s,]+/))
    .map(ca.cleanDomain).filter(d => d && d !== own).filter((d, i, a) => a.indexOf(d) === i).slice(0, 5);

// ─── Routes ──────────────────────────────────────────────────────────

/** @route GET /analyzer/config – countries, prices, saved keys (masked), wallet balance */
const getConfig = async (req, res, next) => {
    try {
        const wallet = (await query(`SELECT balance FROM wallets WHERE user_id = $1 ORDER BY id DESC LIMIT 1`, [req.client.id])).rows[0];
        res.json({
            countries: Object.entries(ca.COUNTRIES).map(([code, c]) => ({ code, name: c.name })),
            prices: await billing.getPrices(), keys: await billing.keysView(req.client.id),
            wallet_balance: Math.round(Number(wallet?.balance || 0) * 100) / 100
        });
    } catch (error) { next(error); }
};

/** @route PUT /analyzer/keys { d4s_login, d4s_password, openai } – checked (free calls) before they are saved */
const saveKeys = async (req, res, next) => {
    try {
        const k = { d4s_login: text(req.body.d4s_login, 255), d4s_password: text(req.body.d4s_password, 255), openai: text(req.body.openai, 400) };
        if (!k.d4s_login || !k.d4s_password || !k.openai) return bad(res, 'Enter your DataForSEO login, DataForSEO API password and OpenAI key');
        const check = await billing.verifyKeys(k);
        if (!check.ok) return res.status(400).json({ error: 'Validation Error', message: Object.values(check.errors).join(' · '), errors: check.errors });
        await billing.saveKeys(req.client.id, k);
        res.json({ message: `Keys checked and saved${check.d4s_balance !== null ? ` – DataForSEO balance $${check.d4s_balance.toFixed(2)}` : ''}`, keys: await billing.keysView(req.client.id), d4s_balance: check.d4s_balance });
    } catch (error) { next(error); }
};

/** @route DELETE /analyzer/keys */
const deleteKeys = async (req, res, next) => {
    try { await billing.deleteKeys(req.client.id); res.json({ message: 'Your API keys were removed', keys: { saved: false } }); } catch (error) { next(error); }
};

/** @route GET /analyzer/charges – what the client paid with credits */
const listCharges = async (req, res, next) => {
    try {
        const rows = (await query(
            `SELECT c.id, c.kind, c.amount, c.status, c.created_at, p.client_domain FROM marketplace_analyzer_charges c
             LEFT JOIN client_analyzer_projects p ON p.id = c.project_id WHERE c.client_user_id = $1 ORDER BY c.created_at DESC LIMIT 200`, [req.client.id]
        )).rows;
        res.json({ charges: rows.map(r => ({ ...r, amount: Number(r.amount), kind_name: billing.KIND_NAME[r.kind] || r.kind })) });
    } catch (error) { next(error); }
};

/** @route GET /analyzer/projects */
const listProjects = async (req, res, next) => {
    try {
        const rows = (await query(
            `SELECT p.*, (p.data->'client'->>'authority')::numeric AS authority, (p.data->'client'->>'etv')::numeric AS etv,
                    COALESCE(jsonb_array_length(p.data->'competitors'), 0) AS competitors, (p.data ? 'content') AS has_content
             FROM client_analyzer_projects p WHERE p.client_user_id = $1 ORDER BY p.updated_at DESC LIMIT 200`,
            [req.client.id]
        )).rows;
        res.json({
            projects: rows.map(p => ({
                ...projectRow(p), authority: p.authority === null ? null : Number(p.authority), etv: p.etv === null ? null : Number(p.etv),
                competitors: Number(p.competitors), has_content: !!p.has_content
            }))
        });
    } catch (error) { next(error); }
};

/** @route POST /analyzer/projects { website, country, keywords?, competitors?, name?, pay_with, posts_per_month?, months?, services?, exclude? } – creates + runs the full audit */
const createProject = async (req, res, next) => {
    try {
        const domain = ca.cleanDomain(req.body.website || req.body.client_domain);
        if (!domain) return bad(res, 'Please enter your website, e.g. example.com');
        const count = Number((await query(`SELECT COUNT(*) AS c FROM client_analyzer_projects WHERE client_user_id = $1`, [req.client.id])).rows[0].c);
        if (count >= MAX_PROJECTS) return bad(res, `You can keep up to ${MAX_PROJECTS} analyses – delete an old one first`);
        const payWith = req.body.pay_with;
        const why = await cannotRun(req, 'audit', payWith);
        if (why) return bad(res, why);
        const country = ca.COUNTRIES[req.body.country] ? req.body.country : 'us';
        const p = (await query(
            `INSERT INTO client_analyzer_projects (name, client_domain, country, keywords, deep, created_by, competitors_manual, client_user_id, marketplace, data)
             VALUES ($1, $2, $3, $4, FALSE, $5, $6, $5, $7, $8) RETURNING *`,
            [text(req.body.name) || domain, domain, country, JSON.stringify(cleanKeywords(req.body.keywords)), req.client.id,
                JSON.stringify(cleanCompetitors(req.body.competitors, domain)), req.params.marketplace, JSON.stringify({ content_settings: contentSettings(req.body) })]
        )).rows[0];
        try { await startAudit(req, p, payWith); } catch (err) {
            await query(`DELETE FROM client_analyzer_projects WHERE id = $1`, [p.id]); // nothing ran – no empty project left behind
            if (payError(res, err)) return; throw err;
        }
        res.status(201).json({ message: `Full audit started${await paidNote(payWith)} – ${AUDIT_STARTED}`, project: projectRow(await ownProject({ ...req, params: { id: p.id } })) });
    } catch (error) { next(error); }
};

/** @route GET /analyzer/projects/:id – the analysis, without our internal data */
const getProject = async (req, res, next) => {
    try {
        const p = await ownProject(req);
        if (!p) return bad(res, 'Analysis not found', 404);
        const data = p.data || {};
        const gap = (data.gap || []).filter(g => !(g.authority !== null && g.authority !== undefined && g.authority < 5)).slice(0, 300);
        const ours = await ca.ourSitesByDomain(gap.map(g => g.domain));
        const ai = data.ai ? { brand: data.ai.brand, summary: data.ai.summary, category: data.ai.category, niche_keywords: data.ai.niche_keywords || [], targets: data.ai.targets || [] } : null;
        let content = data.content || null;
        if (content) { content = { ...content }; delete content.cost; delete content.cost_breakdown; }
        const hasResult = !!(data.client || data.gap || data.ai);
        // marketplace prices (what the client pays) – never the blogger price
        const rules = await mp.getRules(p.marketplace || req.params.marketplace, 'normal');
        const sell = (blogger) => mp.applyRules(blogger, rules);
        const plan = data.plan_suggestion ? (() => {
            const ps = data.plan_suggestion;
            const gp = (ps.gp || []).map(x => ({ domain: x.domain, dr: x.dr, traffic: x.traffic, price: sell(x.price), title: x.title, anchor: x.anchor, target_url: x.target_url, reasons: x.reasons || [] }));
            const ne = (ps.ne || []).map(x => ({ domain: x.domain, dr: x.dr, traffic: x.traffic, price: sell(x.price), post_url: x.post_url, post_title: x.post_title, anchor: x.anchor, target_url: x.target_url, reasons: x.reasons || [] }));
            const packages = (ps.packages || []).map(k => ({ code: k.code, name: k.name, category: k.category, price: k.price, quantity: k.quantity || 1, links: k.links, target_url: k.target_url, topics: k.topics || [], headline: k.headline || '', angle: k.angle || '', anchors: k.anchors || [] }));
            const sum = (list) => Math.round(list.reduce((a, x) => a + (x.price || 0) * (x.quantity || 1), 0) * 100) / 100;
            return { level: ps.level_label || '', reason: String(ps.reason || '').replace("the client's", 'yours'), why: ps.why || '', gp, ne, packages, notes: (ps.notes || []).map(n => n.replace(/ via outreach/g, ' (ask us to get them)').replace('the team picks the post when ordering', 'we pick the best post when you order')),
                totals: { gp: sum(gp), ne: sum(ne), packages: sum(packages), all: sum([...gp, ...ne, ...packages]) } };
        })() : null;
        res.json({
            project: projectRow(p),
            data: {
                client: data.client || null, competitors: data.competitors || [], competitor_source: data.competitor_source || null,
                top_pages: data.top_pages || [], top_keywords: data.top_keywords || [], ai,
                notes: (data.notes || []).map(clientMessage),
                gap: gap.map(g => ({ domain: g.domain, authority: g.authority ?? null, linked_to: g.linked_to || [], on_marketplace: ours.has(g.domain) })),
                gap_shown: gap.length, gap_found: (data.gap || []).length, gap_total: data.gap_total || null,
                content, plan, content_settings: data.content_settings || null
            },
            // our matching sites at marketplace prices
            suggestions: hasResult ? (await ca.suggestSites(p)).filter(s => !s.already_links).map(s => ({
                domain: s.domain, dr: s.dr, da: s.da, traffic: s.traffic, category: s.category || null, reasons: s.reasons || [],
                gp_price: sell(s.gp_price), ne_price: sell(s.ne_price)
            })) : []
        });
    } catch (error) { next(error); }
};

/** @route PUT /analyzer/projects/:id { name, country, keywords, competitors, posts_per_month, months, services, exclude } */
const updateProject = async (req, res, next) => {
    try {
        const p = await ownProject(req);
        if (!p) return bad(res, 'Analysis not found', 404);
        const b = req.body;
        await query(
            `UPDATE client_analyzer_projects SET name = $1, country = $2, keywords = $3, competitors_manual = $4, data = data || $6::jsonb, updated_at = NOW() WHERE id = $5`,
            [text(b.name ?? p.name) || p.client_domain, ca.COUNTRIES[b.country] ? b.country : p.country,
                JSON.stringify(b.keywords !== undefined ? cleanKeywords(b.keywords) : p.keywords),
                JSON.stringify(b.competitors !== undefined ? cleanCompetitors(b.competitors, p.client_domain) : (p.competitors_manual || [])), p.id,
                JSON.stringify({ content_settings: contentSettings(b, p.data?.content_settings || {}) })]
        );
        res.json({ message: 'Saved – press Run the audit again to update the results', project: projectRow(await ownProject(req)) });
    } catch (error) { next(error); }
};

/** @route POST /analyzer/projects/:id/refresh { pay_with } – runs the full audit again */
const refreshProject = async (req, res, next) => {
    try {
        const p = await ownProject(req);
        if (!p) return bad(res, 'Analysis not found', 404);
        if (ca.isRunning(p.id)) return bad(res, 'This audit is already running');
        const payWith = req.body.pay_with;
        const why = await cannotRun(req, 'audit', payWith);
        if (why) return bad(res, why);
        try { await startAudit(req, p, payWith); } catch (err) { if (payError(res, err)) return; throw err; }
        res.json({ message: `Full audit started${await paidNote(payWith)} – ${AUDIT_STARTED}`, project: projectRow(await ownProject(req)) });
    } catch (error) { next(error); }
};

/** @route GET /analyzer/projects/:id/content.xlsx */
const contentXlsx = async (req, res, next) => {
    try {
        const p = await ownProject(req);
        if (!p) return bad(res, 'Analysis not found', 404);
        const content = p.data?.content;
        if (!(content?.version >= 2)) return bad(res, 'Build the content strategy first');
        const buf = await require('../utils/contentStrategyXlsx').buildWorkbook(p, content);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="content-strategy-${p.client_domain.replace(/[^a-z0-9.-]/gi, '')}.xlsx"`);
        res.send(Buffer.from(buf));
    } catch (error) { next(error); }
};

/** @route DELETE /analyzer/projects/:id */
const deleteProject = async (req, res, next) => {
    try {
        const p = await ownProject(req);
        if (!p) return bad(res, 'Analysis not found', 404);
        if (ca.isRunning(p.id)) return bad(res, 'Wait until the analysis has finished');
        await query(`DELETE FROM client_analyzer_items WHERE project_id = $1`, [p.id]);
        await query(`DELETE FROM client_analyzer_projects WHERE id = $1 AND client_user_id = $2`, [p.id, req.client.id]);
        res.json({ message: 'Analysis deleted' });
    } catch (error) { next(error); }
};

module.exports = { requirePro, getConfig, saveKeys, deleteKeys, listCharges, listProjects, createProject, getProject, updateProject, refreshProject, contentXlsx, deleteProject };
