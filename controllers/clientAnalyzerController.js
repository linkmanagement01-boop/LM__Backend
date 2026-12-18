/**
 * Client Analyzer (admin + manager) – see utils/clientAnalyzer.js for the data side.
 *
 * Phase 1: projects (client URL → analysis), our-site suggestions, link plan.
 * Phase 2: plan → work. Sites we don't have go to the Outreach Team (marketplace_outreach_requests, source
 *          'client_analyzer'); our sites become a normal order for a team member (same as Manager → Create Order).
 *          Item progress follows those records: planned → in outreach → added → ordered → live.
 */

const { query, transaction } = require('../config/database');
const ca = require('../utils/clientAnalyzer');

const bad = (res, message, code = 400) => res.status(code).json({ error: 'Validation Error', message });
const text = (v, max = 255) => String(v ?? '').trim().slice(0, max);
const money = (v) => (v === '' || v === null || v === undefined || isNaN(Number(v)) ? null : Math.round(Number(v) * 100) / 100);

const LINK_TYPES = ['GP', 'NE'];
const OPEN_OUTREACH = ['requested', 'assigned', 'submitted', 'sent_back'];

// ─── Helpers ────────────────────────────────────────────────────────

const getProject = async (id) => (await query(
    `SELECT p.*, u.name AS created_by_name FROM client_analyzer_projects p LEFT JOIN users u ON u.id = p.created_by WHERE p.id = $1`,
    [parseInt(id) || 0]
)).rows[0];

const projectRow = (p) => ({
    id: p.id, name: p.name, client_name: p.client_name || '', client_domain: p.client_domain, country: p.country,
    keywords: p.keywords || [], notes: p.notes || '', deep: !!p.deep, competitors_manual: p.competitors_manual || [],
    status: ca.isRunning(p.id) ? 'running' : p.status, job: p.job || null, progress: p.progress, error: p.error,
    last_cost: Number(p.last_cost), total_cost: Number(p.total_cost), analyzed_at: p.analyzed_at,
    created_by_name: p.created_by_name || null, created_at: p.created_at, updated_at: p.updated_at
});

/** Blogger price of one of our sites for a link type */
const sitePrice = async (siteId, linkType) => {
    const s = (await query(`SELECT gp_price, niche_edit_price FROM new_sites WHERE id = $1`, [siteId])).rows[0];
    if (!s) return null;
    const n = Number(String((linkType === 'NE' ? s.niche_edit_price : s.gp_price) || '').replace(/[^0-9.]/g, ''));
    return n > 0 ? n : null;
};

/**
 * Bring plan items up to date with the Outreach Team and orders:
 *  - outreach request "added" → the site is ours now (ready to order); "not_possible" → not possible
 *  - order line completed (status 8) → live (with the live URL); order rejected → order_rejected
 */
const syncItems = async (projectId) => {
    await query(
        `UPDATE client_analyzer_items i
         SET kind = 'ours', site_id = r.site_id, status = 'planned', updated_at = NOW()
         FROM marketplace_outreach_requests r
         WHERE i.project_id = $1 AND i.outreach_request_id = r.id AND i.status = 'in_outreach' AND r.status = 'added' AND r.site_id IS NOT NULL`,
        [projectId]
    );
    await query(
        `UPDATE client_analyzer_items i SET status = 'not_possible', updated_at = NOW()
         FROM marketplace_outreach_requests r
         WHERE i.project_id = $1 AND i.outreach_request_id = r.id AND i.status = 'in_outreach' AND r.status = 'not_possible'`,
        [projectId]
    );
    // prices of sites that just became ours
    const noPrice = (await query(`SELECT id, site_id, link_type FROM client_analyzer_items WHERE project_id = $1 AND kind = 'ours' AND price IS NULL AND site_id IS NOT NULL`, [projectId])).rows;
    for (const i of noPrice) await query(`UPDATE client_analyzer_items SET price = $1 WHERE id = $2`, [await sitePrice(i.site_id, i.link_type), i.id]);

    await query(
        `UPDATE client_analyzer_items i SET status = 'live', live_url = d.submit_url, updated_at = NOW()
         FROM new_order_processes p JOIN new_order_process_details d ON d.new_order_process_id = p.id
         WHERE i.project_id = $1 AND i.status = 'ordered' AND p.new_order_id = i.order_db_id AND d.new_site_id = i.site_id AND d.status = 8`,
        [projectId]
    );
    await query(
        `UPDATE client_analyzer_items i SET status = 'order_rejected', updated_at = NOW()
         FROM new_orders o WHERE i.project_id = $1 AND i.status = 'ordered' AND o.id = i.order_db_id AND o.new_order_status = 6`,
        [projectId]
    );
};

const PKG_TYPES = ['PBN', 'PR'];

const listItems = async (projectId) => (await query(
    `SELECT i.*, r.status AS outreach_status, a.name AS outreach_member, o.order_id AS order_code, o.new_order_status,
            ns.da, ns.dr
     FROM client_analyzer_items i
     LEFT JOIN marketplace_outreach_requests r ON r.id = i.outreach_request_id
     LEFT JOIN users a ON a.id = r.assigned_to
     LEFT JOIN new_orders o ON o.id = i.order_db_id
     LEFT JOIN new_sites ns ON ns.id = i.site_id
     WHERE i.project_id = $1 ORDER BY i.created_at, i.id`, [projectId]
)).rows.map(i => ({
    id: i.id, kind: i.kind, site_id: i.site_id, domain: i.domain, link_type: i.link_type, target_url: i.target_url || '', anchor: i.anchor || '',
    price: i.price === null ? null : Number(i.price), budget: i.budget === null ? null : Number(i.budget), note: i.note || '',
    status: i.status, outreach_request_id: i.outreach_request_id, outreach_status: i.outreach_status || null, outreach_member: i.outreach_member || null,
    order_db_id: i.order_db_id, order_ref: i.order_code || i.order_ref || null, live_url: i.live_url || null,
    da: i.da === null || i.da === undefined ? null : Number(i.da), dr: i.dr === null || i.dr === undefined ? null : Number(i.dr),
    topic: i.topic || '', post_url: i.post_url || '', package_code: i.package_code || null, quantity: i.quantity || null, details: i.details || {},
    created_at: i.created_at
}));

// ─── Config ─────────────────────────────────────────────────────────

/** @route GET /client-analyzer/config – keys set?, countries, today's spend and the cap, estimates */
const getConfig = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        res.json({
            configured: ca.configured(),
            countries: Object.entries(ca.COUNTRIES).map(([code, c]) => ({ code, name: c.name })),
            daily_cap: ca.DAILY_CAP(), spent_today: Math.round((await ca.spentToday()) * 10000) / 10000,
            estimate: ca.ESTIMATE,
            // client report: our marketplace brand + where "Book a call" goes (its support chat)
            brand: (() => { const b = require('../utils/marketplace').getBrand(); return { name: b.name, url: b.url, support_url: `${b.url}/support` }; })()
        });
    } catch (error) { next(error); }
};

/** @route GET /client-analyzer/teams – team members (order "Assign Team") */
const getTeams = async (req, res, next) => {
    try {
        res.json({ teams: (await query(`SELECT id, name, email FROM users WHERE LOWER(role) = 'team' AND COALESCE(status, 1) = 1 ORDER BY name`)).rows });
    } catch (error) { next(error); }
};

// ─── Projects ───────────────────────────────────────────────────────

/** @route GET /client-analyzer/projects?search= */
const listProjects = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const params = [];
        // only our team's projects – marketplace clients' own analyses are not listed here
        let where = 'WHERE p.client_user_id IS NULL';
        const s = text(req.query.search, 100);
        if (s) { params.push(`%${s}%`); where += ` AND (p.name ILIKE $1 OR p.client_domain ILIKE $1 OR p.client_name ILIKE $1)`; }
        const rows = (await query(
            `SELECT p.*, u.name AS created_by_name,
                    (p.data->'client'->>'authority')::numeric AS authority, (p.data->'client'->>'etv')::numeric AS etv,
                    COALESCE(jsonb_array_length(p.data->'competitors'), 0) AS competitors,
                    (SELECT COUNT(*) FROM client_analyzer_items i WHERE i.project_id = p.id)::int AS items,
                    (SELECT COUNT(*) FROM client_analyzer_items i WHERE i.project_id = p.id AND i.status = 'in_outreach')::int AS in_outreach,
                    (SELECT COUNT(*) FROM client_analyzer_items i WHERE i.project_id = p.id AND i.status = 'ordered')::int AS ordered,
                    (SELECT COUNT(*) FROM client_analyzer_items i WHERE i.project_id = p.id AND i.status = 'live')::int AS live
             FROM client_analyzer_projects p LEFT JOIN users u ON u.id = p.created_by
             ${where} ORDER BY p.updated_at DESC LIMIT 300`, params
        )).rows;
        res.json({
            projects: rows.map(p => ({
                ...projectRow(p), authority: p.authority === null ? null : Number(p.authority), etv: p.etv === null ? null : Number(p.etv),
                competitors: Number(p.competitors), items: p.items, in_outreach: p.in_outreach, ordered: p.ordered, live: p.live
            }))
        });
    } catch (error) { next(error); }
};

/** Refuse a run when keys are missing or today's budget can't cover it → message or null. kind: normal | deep | content | plan */
const cannotRun = async (deep, kind) => {
    const c = ca.configured();
    if (kind !== 'plan' && !c.dataforseo) return 'DataForSEO is not set up (DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD in .env)';
    if (kind === 'content' && !c.openai) return 'OpenAI is not set up (OPENAI_API_KEY)';
    const spent = await ca.spentToday();
    const est = kind ? ca.ESTIMATE[kind] : deep ? ca.ESTIMATE.deep : ca.ESTIMATE.normal;
    if (spent + est > ca.DAILY_CAP()) {
        return `Today's Client Analyzer budget is $${ca.DAILY_CAP()} – $${spent.toFixed(2)} used, this run needs about $${est.toFixed(2)}. Try again tomorrow.`;
    }
    return null;
};

const cleanKeywords = (raw) => (Array.isArray(raw) ? raw : String(raw || '').split(/[\n,]/))
    .map(k => text(k, 80)).filter(Boolean).filter((k, i, a) => a.indexOf(k) === i).slice(0, 5);
/** Up to 5 competitor sites typed in (URLs or domains) → clean domains, never the client itself */
const cleanCompetitors = (raw, clientDomain) => (Array.isArray(raw) ? raw : String(raw || '').split(/[\s,]+/))
    .map(ca.cleanDomain).filter(d => d && d !== clientDomain).filter((d, i, a) => a.indexOf(d) === i).slice(0, 5);

/** @route POST /client-analyzer/projects { client_domain, client_name?, name?, country, keywords?, notes?, deep? } – creates + runs */
const createProject = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const domain = ca.cleanDomain(req.body.client_domain);
        if (!domain) return bad(res, 'Please enter the client’s website, e.g. example.com');
        const country = ca.COUNTRIES[req.body.country] ? req.body.country : 'us';
        const deep = !!req.body.deep;
        const why = await cannotRun(deep);
        if (why) return bad(res, why, 402);
        const p = (await query(
            `INSERT INTO client_analyzer_projects (name, client_name, client_domain, country, keywords, notes, deep, created_by, competitors_manual)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
            [text(req.body.name) || domain, text(req.body.client_name) || null, domain, country, JSON.stringify(cleanKeywords(req.body.keywords)),
                text(req.body.notes, 2000) || null, deep, req.user.id, JSON.stringify(cleanCompetitors(req.body.competitors, domain))]
        )).rows[0];
        await ca.startRun(p.id);
        res.status(201).json({ message: 'Analysis started – this takes about a minute', project: projectRow(await getProject(p.id)) });
    } catch (error) { next(error); }
};

/** @route GET /client-analyzer/projects/:id – project, analysis, our-site suggestions (live), plan items (synced) */
const getProjectDetail = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const p = await getProject(req.params.id);
        if (!p) return bad(res, 'Project not found', 404);
        await syncItems(p.id);
        const data = p.data || {};
        // mark gap sites we already have, and ones already asked from the Outreach Team
        const gap = (data.gap || []).filter(g => !(g.authority !== null && g.authority !== undefined && g.authority < 5)).slice(0, 300);
        const ours = await ca.ourSitesByDomain(gap.map(g => g.domain));
        const asked = new Map((await query(
            `SELECT DISTINCT ON (domain) domain, status FROM marketplace_outreach_requests WHERE domain = ANY($1::text[]) ORDER BY domain, id DESC`,
            [gap.map(g => g.domain)]
        ).catch(() => ({ rows: [] }))).rows.map(r => [r.domain, r.status]));
        const items = await listItems(p.id);
        const planned = new Set(items.map(i => i.domain));
        res.json({
            project: projectRow(p),
            data: {
                ...data,
                gap: gap.map(g => ({ ...g, ours: ours.get(g.domain) || null, outreach_status: asked.get(g.domain) || null, in_plan: planned.has(g.domain) })),
                gap_shown: gap.length, gap_found: (data.gap || []).length
            },
            suggestions: p.status === 'ready' || data.ai || data.gap ? (await ca.suggestSites(p)).map(s => ({ ...s, in_plan: planned.has(s.domain) })) : [],
            items
        });
    } catch (error) { next(error); }
};

/** @route PUT /client-analyzer/projects/:id { name, client_name, country, keywords, notes, deep } */
const updateProject = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const p = await getProject(req.params.id);
        if (!p) return bad(res, 'Project not found', 404);
        const b = req.body;
        await query(
            `UPDATE client_analyzer_projects SET name = $1, client_name = $2, country = $3, keywords = $4, notes = $5, deep = $6, competitors_manual = $7, updated_at = NOW() WHERE id = $8`,
            [text(b.name ?? p.name) || p.client_domain, b.client_name !== undefined ? text(b.client_name) || null : p.client_name,
                ca.COUNTRIES[b.country] ? b.country : p.country, JSON.stringify(b.keywords !== undefined ? cleanKeywords(b.keywords) : p.keywords),
                b.notes !== undefined ? text(b.notes, 2000) || null : p.notes, b.deep !== undefined ? !!b.deep : p.deep,
                JSON.stringify(b.competitors !== undefined ? cleanCompetitors(b.competitors, p.client_domain) : (p.competitors_manual || [])), p.id]
        );
        res.json({ message: 'Saved', project: projectRow(await getProject(p.id)) });
    } catch (error) { next(error); }
};

/** @route POST /client-analyzer/projects/:id/refresh { deep? } – runs the paid analysis again */
const refreshProject = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const p = await getProject(req.params.id);
        if (!p) return bad(res, 'Project not found', 404);
        if (ca.isRunning(p.id)) return bad(res, 'This analysis is already running');
        const deep = req.body.deep !== undefined ? !!req.body.deep : p.deep;
        const why = await cannotRun(deep);
        if (why) return bad(res, why, 402);
        if (deep !== p.deep) await query(`UPDATE client_analyzer_projects SET deep = $1 WHERE id = $2`, [deep, p.id]);
        await ca.startRun(p.id);
        res.json({ message: 'Analysis started – this takes about a minute', project: projectRow(await getProject(p.id)) });
    } catch (error) { next(error); }
};

/** @route POST /client-analyzer/projects/:id/content – build the TOFU / MOFU / BOFU content strategy (paid) */
/** @route POST /client-analyzer/projects/:id/suggest-plan – suggested full link plan (AI topics + anchors, cents) */
const startExtraJob = (kind) => async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const p = await getProject(req.params.id);
        if (!p) return bad(res, 'Project not found', 404);
        if (ca.isRunning(p.id)) return bad(res, 'Something is already running for this project – wait until it finishes');
        if (!p.data?.client) return bad(res, 'Run the analysis first');
        const why = await cannotRun(false, kind);
        if (why) return bad(res, why, 402);
        if (kind === 'content') {
            // calendar settings: posts per month (2–20), number of months (1–12), first month (YYYY-MM, default next month)
            const s = { posts_per_month: Math.min(20, Math.max(2, parseInt(req.body.posts_per_month) || 10)), months: Math.min(12, Math.max(1, parseInt(req.body.months) || 6)) };
            if (/^\d{4}-\d{2}$/.test(String(req.body.start_month || ''))) s.start_month = req.body.start_month;
            // optional: what the client really sells / topics to keep out (the plan only covers these services)
            const txt = (v) => String(v || '').replace(/[\u0000-\u001f]+/g, ' ').trim().slice(0, 1500);
            s.services = txt(req.body.services); s.exclude = txt(req.body.exclude);
            await query(`UPDATE client_analyzer_projects SET data = data || $1::jsonb WHERE id = $2`, [JSON.stringify({ content_settings: s }), p.id]);
        }
        await ca.startJob(p.id, kind);
        res.json({ message: kind === 'content' ? 'Building the content strategy – about 10 minutes (audit, pillars, calendar, title checks, AI plan)' : 'Building the suggested plan – this can take a minute', project: projectRow(await getProject(p.id)) });
    } catch (error) { next(error); }
};

/**
 * @route POST /client-analyzer/projects/:id/apply-plan { sections?: ['gp','ne','packages'] }
 * Puts the suggested plan into the link plan (sites already in the plan are skipped).
 */
const applyPlan = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const p = await getProject(req.params.id);
        if (!p) return bad(res, 'Project not found', 404);
        const plan = p.data?.plan_suggestion;
        if (!plan) return bad(res, 'Suggest a plan first');
        const sections = Array.isArray(req.body.sections) && req.body.sections.length ? req.body.sections : ['gp', 'ne', 'packages'];
        let added = 0;
        const ins = async (row) => {
            const r = (await query(
                `INSERT INTO client_analyzer_items (project_id, kind, site_id, domain, link_type, target_url, anchor, price, topic, post_url, package_code, quantity, details, status, created_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'planned',$14) ON CONFLICT (project_id, domain) DO NOTHING RETURNING id`,
                [p.id, row.kind, row.site_id || null, row.domain, row.link_type, row.target_url || null, row.anchor || null, row.price ?? null,
                    row.topic || null, row.post_url || null, row.package_code || null, row.quantity || null, JSON.stringify(row.details || {}), req.user.id]
            )).rows[0];
            if (r) added++;
        };
        if (sections.includes('gp')) for (const g of plan.gp || []) await ins({ kind: 'ours', site_id: g.site_id, domain: g.domain, link_type: 'GP', target_url: g.target_url, anchor: g.anchor, price: g.price, topic: g.title });
        if (sections.includes('ne')) for (const n of plan.ne || []) await ins({ kind: 'ours', site_id: n.site_id, domain: n.domain, link_type: 'NE', target_url: n.target_url, anchor: n.anchor, price: n.price, post_url: n.post_url, topic: n.post_title });
        if (sections.includes('packages')) {
            for (const k of plan.packages || []) {
                await ins({
                    kind: 'package', domain: `package:${k.code}`, link_type: k.code.startsWith('pr') ? 'PR' : 'PBN', target_url: k.target_url,
                    anchor: (k.anchors || []).join(', '), price: k.price * (k.quantity || 1), package_code: k.code, quantity: k.quantity || 1,
                    topic: k.headline || (k.topics || []).join(' | '), details: { name: k.name, category: k.category, links: k.links, topics: k.topics || [], headline: k.headline || '', angle: k.angle || '', anchors: k.anchors || [] }
                });
            }
        }
        await query(`UPDATE client_analyzer_projects SET updated_at = NOW() WHERE id = $1`, [p.id]);
        res.json({ message: added ? `${added} line${added > 1 ? 's' : ''} added to the link plan` : 'Everything in the suggestion is already in the plan', items: await listItems(p.id) });
    } catch (error) { next(error); }
};

/**
 * @route POST /client-analyzer/projects/:id/add-package { code, quantity? }
 * Any PBN / PR package into the link plan ("Explore packages"). Topics / PR headline come from the suggested plan when it has the same kind.
 */
const addPackage = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const p = await getProject(req.params.id);
        if (!p) return bad(res, 'Project not found', 404);
        const pkg = await require('../utils/packages').get(String(req.body.code || ''));
        if (!pkg || !pkg.active) return bad(res, 'Package not found');
        // PBN is priced per link: quantity = number of links (default 5 when none is given)
        const quantity = Math.min(pkg.per_link ? 100 : 20, Math.max(1, parseInt(req.body.quantity) || (pkg.per_link ? 5 : 1)));
        const isPr = pkg.category === 'press_release';
        const fromPlan = (p.data?.plan_suggestion?.packages || []).find(k => (k.code.startsWith('pr') ? 'pr' : 'pbn') === (isPr ? 'pr' : 'pbn')) || {};
        const target = fromPlan.target_url || (p.data?.ai?.targets?.[0]?.url) || `https://${p.client_domain}/`;
        const r = (await query(
            `INSERT INTO client_analyzer_items (project_id, kind, domain, link_type, target_url, anchor, price, topic, package_code, quantity, details, status, created_by)
             VALUES ($1,'package',$2,$3,$4,$5,$6,$7,$8,$9,$10,'planned',$11) ON CONFLICT (project_id, domain) DO NOTHING RETURNING id`,
            [p.id, `package:${pkg.code}`, isPr ? 'PR' : 'PBN', target, (fromPlan.anchors || [p.data?.ai?.brand || p.client_domain]).join(', '), pkg.price * quantity,
                fromPlan.headline || (fromPlan.topics || []).join(' | ') || null, pkg.code, quantity,
                JSON.stringify({ name: pkg.name, category: pkg.category_name, links: pkg.per_link ? quantity : pkg.links, topics: isPr ? [] : (fromPlan.topics || []), headline: isPr ? (fromPlan.headline || '') : '', angle: isPr ? (fromPlan.angle || '') : '', anchors: fromPlan.anchors || [] }),
                req.user.id]
        )).rows[0];
        if (!r) return bad(res, `${pkg.name} is already in the plan`);
        await query(`UPDATE client_analyzer_projects SET updated_at = NOW() WHERE id = $1`, [p.id]);
        res.status(201).json({ message: `${pkg.name} added to the link plan`, items: await listItems(p.id) });
    } catch (error) { next(error); }
};

/** @route GET /client-analyzer/projects/:id/content.xlsx – the content strategy as the skill's 6-tab Excel */
const contentXlsx = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const p = await getProject(req.params.id);
        if (!p) return bad(res, 'Project not found', 404);
        const content = p.data?.content;
        if (!(content?.version >= 2)) return bad(res, 'Build the content strategy first (the Excel needs the new version)');
        const buf = await require('../utils/contentStrategyXlsx').buildWorkbook(p, content);
        const name = `content-strategy-${p.client_domain.replace(/[^a-z0-9.-]/gi, '')}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
        res.send(Buffer.from(buf));
    } catch (error) { next(error); }
};

/** @route DELETE /client-analyzer/projects/:id – only when nothing went to outreach / orders */
const deleteProject = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const p = await getProject(req.params.id);
        if (!p) return bad(res, 'Project not found', 404);
        if (ca.isRunning(p.id)) return bad(res, 'Wait until the analysis has finished');
        const busy = Number((await query(`SELECT COUNT(*) AS c FROM client_analyzer_items WHERE project_id = $1 AND status IN ('in_outreach', 'ordered', 'live')`, [p.id])).rows[0].c);
        if (busy) return bad(res, `${busy} plan item${busy > 1 ? 's are' : ' is'} with the Outreach Team or in an order – the project can't be deleted`);
        await transaction(async (c) => {
            await c.query(`DELETE FROM client_analyzer_items WHERE project_id = $1`, [p.id]);
            await c.query(`DELETE FROM client_analyzer_projects WHERE id = $1`, [p.id]);
        });
        res.json({ message: 'Project deleted' });
    } catch (error) { next(error); }
};

// ─── Plan items ─────────────────────────────────────────────────────

/**
 * @route POST /client-analyzer/projects/:id/items { items: [{ site_id? | domain, link_type, target_url, anchor, budget?, note? }] }
 * With a site_id (or a domain we already have) → one of our sites; otherwise → a site for the Outreach Team.
 */
const addItems = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const p = await getProject(req.params.id);
        if (!p) return bad(res, 'Project not found', 404);
        const list = Array.isArray(req.body.items) ? req.body.items.slice(0, 200) : [];
        if (!list.length) return bad(res, 'Nothing to add');
        const added = [];
        const skipped = [];
        for (const it of list) {
            const linkType = LINK_TYPES.includes(String(it.link_type).toUpperCase()) ? String(it.link_type).toUpperCase() : 'GP';
            let siteId = parseInt(it.site_id) || null;
            let domain = ca.cleanDomain(it.domain);
            if (siteId) {
                const s = (await query(`SELECT id, root_domain FROM new_sites WHERE id = $1 AND site_status = '1' AND (delete_site IS NULL OR delete_site = 0)`, [siteId])).rows[0];
                if (!s) { skipped.push({ domain: domain || String(siteId), reason: 'Site is not approved / not found' }); continue; }
                domain = ca.cleanDomain(s.root_domain);
            } else if (domain) {
                const ours = (await ca.ourSitesByDomain([domain])).get(domain);
                if (ours) siteId = ours.site_id;
            }
            if (!domain) { skipped.push({ domain: String(it.domain || ''), reason: 'Not a valid domain' }); continue; }
            if (domain === p.client_domain) { skipped.push({ domain, reason: 'That is the client’s own site' }); continue; }
            const row = (await query(
                `INSERT INTO client_analyzer_items (project_id, kind, site_id, domain, link_type, target_url, anchor, price, budget, note, status, created_by)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                 ON CONFLICT (project_id, domain) DO NOTHING RETURNING id`,
                [p.id, siteId ? 'ours' : 'outreach', siteId, domain, linkType, text(it.target_url, 1000) || null, text(it.anchor, 200) || null,
                    siteId ? await sitePrice(siteId, linkType) : null, siteId ? null : money(it.budget), text(it.note, 1000) || null,
                    siteId ? 'planned' : 'to_outreach', req.user.id]
            )).rows[0];
            if (row) added.push(domain); else skipped.push({ domain, reason: 'Already in the plan' });
        }
        await query(`UPDATE client_analyzer_projects SET updated_at = NOW() WHERE id = $1`, [p.id]);
        res.status(added.length ? 201 : 200).json({
            message: added.length ? `${added.length} site${added.length > 1 ? 's' : ''} added to the plan` : 'Nothing new added',
            added, skipped, items: await listItems(p.id)
        });
    } catch (error) { next(error); }
};

const EDITABLE = ['planned', 'to_outreach', 'not_possible', 'order_rejected'];

/** @route PUT /client-analyzer/projects/:id/items/:itemId { link_type, target_url, anchor, budget, note } */
const updateItem = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const i = (await query(`SELECT * FROM client_analyzer_items WHERE id = $1 AND project_id = $2`, [parseInt(req.params.itemId) || 0, parseInt(req.params.id) || 0])).rows[0];
        if (!i) return bad(res, 'Plan item not found', 404);
        if (!EDITABLE.includes(i.status)) return bad(res, 'This site is with the Outreach Team or in an order – it can’t be changed here');
        const b = req.body;
        const linkType = b.link_type && LINK_TYPES.includes(String(b.link_type).toUpperCase()) ? String(b.link_type).toUpperCase() : i.link_type;
        await query(
            `UPDATE client_analyzer_items SET link_type = $1, target_url = $2, anchor = $3, budget = $4, note = $5, price = $6, topic = $8, post_url = $9,
                    status = CASE WHEN status = 'order_rejected' THEN 'planned' ELSE status END, updated_at = NOW()
             WHERE id = $7`,
            [i.kind === 'package' ? i.link_type : linkType, b.target_url !== undefined ? text(b.target_url, 1000) || null : i.target_url, b.anchor !== undefined ? text(b.anchor, 500) || null : i.anchor,
                b.budget !== undefined ? money(b.budget) : i.budget, b.note !== undefined ? text(b.note, 1000) || null : i.note,
                i.site_id ? await sitePrice(i.site_id, linkType) : i.price, i.id,
                b.topic !== undefined ? text(b.topic, 1000) || null : i.topic, b.post_url !== undefined ? text(b.post_url, 1000) || null : i.post_url]
        );
        res.json({ message: 'Saved', items: await listItems(i.project_id) });
    } catch (error) { next(error); }
};

/** @route DELETE /client-analyzer/projects/:id/items/:itemId */
const deleteItem = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const i = (await query(`SELECT * FROM client_analyzer_items WHERE id = $1 AND project_id = $2`, [parseInt(req.params.itemId) || 0, parseInt(req.params.id) || 0])).rows[0];
        if (!i) return bad(res, 'Plan item not found', 404);
        if (['in_outreach', 'ordered', 'live'].includes(i.status)) return bad(res, 'This site is with the Outreach Team or in an order – it can’t be removed');
        await query(`DELETE FROM client_analyzer_items WHERE id = $1`, [i.id]);
        res.json({ message: 'Removed from the plan', items: await listItems(i.project_id) });
    } catch (error) { next(error); }
};

// ─── Phase 2: push to outreach / create order ───────────────────────

/** @route POST /client-analyzer/projects/:id/push-outreach { item_ids } – sites we don't have → Outreach Requests */
const pushToOutreach = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const outreach = require('./marketplaceOutreachController');
        await outreach.ensureSchema();
        const p = await getProject(req.params.id);
        if (!p) return bad(res, 'Project not found', 404);
        const ids = (Array.isArray(req.body.item_ids) ? req.body.item_ids : []).map(Number).filter(Boolean);
        const items = (await query(
            `SELECT * FROM client_analyzer_items WHERE project_id = $1 AND id = ANY($2::int[]) AND kind = 'outreach' AND status IN ('to_outreach', 'not_possible')`,
            [p.id, ids]
        )).rows;
        if (!items.length) return bad(res, 'Pick sites marked “Needs outreach”');
        const noBudget = items.filter(i => !(Number(i.budget) >= 1));
        if (noBudget.length) return bad(res, `Enter a budget (max price) for: ${noBudget.map(i => i.domain).join(', ')}`);

        let created = 0, linked = 0;
        for (const i of items) {
            const note = [`Client Analyzer – ${p.name}${p.client_name ? ` (${p.client_name})` : ''} – for ${p.client_domain}`,
                i.link_type === 'NE' ? 'Niche Edit' : 'Guest Post', i.target_url ? `Target: ${i.target_url}` : '', i.note || ''].filter(Boolean).join(' · ').slice(0, 500);
            // the same site already open with the team (from any analysis) → follow that request instead of a duplicate
            const open = (await query(
                `SELECT id FROM marketplace_outreach_requests WHERE domain = $1 AND source = 'client_analyzer' AND status = ANY($2) ORDER BY id DESC LIMIT 1`,
                [i.domain, OPEN_OUTREACH]
            )).rows[0];
            let requestId = open?.id;
            if (requestId) linked++;
            else {
                requestId = (await query(
                    `INSERT INTO marketplace_outreach_requests (marketplace, client_user_id, domain, budget, note, status, source, analyzer_project_id, updated_by)
                     VALUES ('internal', NULL, $1, $2, $3, 'requested', 'client_analyzer', $4, $5) RETURNING id`,
                    [i.domain, Number(i.budget), note, p.id, req.user.id]
                )).rows[0].id;
                created++;
            }
            await query(`UPDATE client_analyzer_items SET status = 'in_outreach', outreach_request_id = $1, updated_at = NOW() WHERE id = $2`, [requestId, i.id]);
        }
        await query(`UPDATE client_analyzer_projects SET updated_at = NOW() WHERE id = $1`, [p.id]);
        res.json({
            message: `${created} site${created === 1 ? '' : 's'} sent to Outreach Requests${linked ? ` (${linked} already open there – linked)` : ''} – assign them to an Outreach Team member`,
            items: await listItems(p.id)
        });
    } catch (error) { next(error); }
};

const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * @route POST /client-analyzer/projects/:id/create-order
 * { item_ids, link_type: 'GP'|'NE', team_id, order_ref, order_package?, category?, fc?, notes? }
 * Same as Manager → Create Order → "Push to Team"; the chosen sites, target pages and anchors go into the instructions.
 */
const createOrder = async (req, res, next) => {
    try {
        await ca.ensureSchema();
        const Task = require('../models/Task');
        const { findInactiveBloggerSites, inactiveSitesMessage } = require('../utils/bloggerStatus');
        const p = await getProject(req.params.id);
        if (!p) return bad(res, 'Project not found', 404);
        const b = req.body;
        const linkType = String(b.link_type || '').toUpperCase();
        if (!LINK_TYPES.includes(linkType)) return bad(res, 'Choose Guest Post or Niche Edit');
        const orderRef = text(b.order_ref, 100);
        if (!orderRef) return bad(res, 'Enter the order reference ID');
        const team = (await query(`SELECT id, name FROM users WHERE id = $1 AND LOWER(role) = 'team'`, [parseInt(b.team_id) || 0])).rows[0];
        if (!team) return bad(res, 'Select a team member');
        const ids = (Array.isArray(b.item_ids) ? b.item_ids : []).map(Number).filter(Boolean);
        const items = (await query(
            `SELECT i.*, ns.root_domain FROM client_analyzer_items i JOIN new_sites ns ON ns.id = i.site_id
             WHERE i.project_id = $1 AND i.id = ANY($2::int[]) AND i.kind = 'ours' AND i.status IN ('planned', 'order_rejected') AND i.link_type = $3`,
            [p.id, ids, linkType]
        )).rows;
        if (!items.length) return bad(res, `Pick ${linkType === 'NE' ? 'Niche Edit' : 'Guest Post'} sites from our inventory that are not ordered yet`);
        const inactive = await findInactiveBloggerSites(items.map(i => i.site_id));
        if (inactive.length) return bad(res, inactiveSitesMessage(inactive));

        const extra = linkType === 'NE' ? 'Post to edit' : 'Article topic';
        const rows = items.map(i => `<tr><td>${esc(i.root_domain)}</td><td>${esc(i.target_url || '')}</td><td>${esc(i.anchor || '')}</td><td>${esc((linkType === 'NE' ? i.post_url : i.topic) || '')}</td></tr>`).join('');
        const notes = `<p><strong>Client Analyzer plan – ${esc(p.name)}</strong> (${items.length} site${items.length > 1 ? 's' : ''}). Please use these sites:</p>`
            + `<table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>Site</th><th>Target page</th><th>Anchor</th><th>${extra}</th></tr>${rows}</table>`
            + (text(b.notes, 5000) ? `<p>${esc(text(b.notes, 5000)).replace(/\n/g, '<br>')}</p>` : '');

        const task = await Task.create({
            created_by: req.user.id, manager_id: req.user.id, assigned_team_id: team.id,
            client_name: p.client_name || p.name, client_website: p.client_domain, no_of_links: items.length,
            order_type: linkType === 'NE' ? 'Niche Edit' : 'Guest Post', order_package: text(b.order_package, 255) || null,
            notes, category: text(b.category, 255) || null, manual_order_id: orderRef, fc: !!b.fc
        });
        await query(
            `UPDATE client_analyzer_items SET status = 'ordered', order_db_id = $1, order_ref = $2, updated_at = NOW() WHERE id = ANY($3::int[])`,
            [task.id, task.order_id, items.map(i => i.id)]
        );
        await query(`UPDATE client_analyzer_projects SET updated_at = NOW() WHERE id = $1`, [p.id]);
        const io = req.app.get('io');
        if (io) { try { require('../utils/socketEvents').emitOrderCreated(io, task); } catch { /* realtime is optional */ } }
        res.status(201).json({ message: `Order #${task.order_id} created and pushed to ${team.name}`, order: { id: task.id, order_id: task.order_id }, items: await listItems(p.id) });
    } catch (error) { next(error); }
};

module.exports = {
    getConfig, getTeams, listProjects, createProject, getProjectDetail, updateProject, refreshProject, deleteProject,
    buildContent: startExtraJob('content'), suggestPlan: startExtraJob('plan'), applyPlan, addPackage, contentXlsx,
    addItems, updateItem, deleteItem, pushToOutreach, createOrder
};
