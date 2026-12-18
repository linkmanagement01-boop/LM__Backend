/**
 * Admin → Marketplace → SEO Audits: every full audit a marketplace client ran – who, which website, how it was paid
 * (credits from the wallet or the client's own API keys), whether it finished, what the client paid and what the
 * DataForSEO + OpenAI calls really cost. Also the price of one audit paid with credits.
 */
const { query } = require('../config/database');
const billing = require('../utils/analyzerBilling');
const ca = require('../utils/clientAnalyzer');

const PAGE_SIZE = 50;
const num = (v) => (v === null || v === undefined ? null : Number(v));

/** @route GET /admin/marketplace/audits?search=&pay=credits|keys&status=done|failed|running&page= */
const listAudits = async (req, res, next) => {
    try {
        await billing.ensureSchema();
        await ca.ensureSchema();
        const where = [];
        const params = [];
        const s = String(req.query.search || '').trim().slice(0, 100);
        if (s) { params.push(`%${s}%`); where.push(`(r.domain ILIKE $${params.length} OR u.name ILIKE $${params.length} OR u.email ILIKE $${params.length})`); }
        if (['credits', 'keys'].includes(req.query.pay)) { params.push(req.query.pay); where.push(`r.pay_with = $${params.length}`); }
        if (['done', 'failed', 'running'].includes(req.query.status)) { params.push(req.query.status); where.push(`r.status = $${params.length}`); }
        const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
        const page = Math.max(1, parseInt(req.query.page) || 1);

        const total = Number((await query(`SELECT COUNT(*) AS c FROM marketplace_analyzer_runs r LEFT JOIN users u ON u.id = r.client_user_id ${w}`, params)).rows[0].c);
        const rows = (await query(
            `SELECT r.*, u.name AS client_name, u.email AS client_email, c.status AS charge_status,
                    (p.id IS NOT NULL) AS project_exists,
                    -- live cost while a run is still going
                    CASE WHEN r.status = 'running' THEN (SELECT COALESCE(SUM(x.cost_usd), 0) FROM client_analyzer_usage x WHERE x.project_id = r.project_id AND x.created_at >= r.started_at) ELSE r.api_cost END AS cost
             FROM marketplace_analyzer_runs r
             LEFT JOIN users u ON u.id = r.client_user_id
             LEFT JOIN marketplace_analyzer_charges c ON c.id = r.charge_id
             LEFT JOIN client_analyzer_projects p ON p.id = r.project_id
             ${w} ORDER BY r.started_at DESC LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`, params
        )).rows;

        // totals over everything (not just this page / filter)
        const t = (await query(
            `SELECT COUNT(*)::int AS runs,
                    COUNT(*) FILTER (WHERE r.status = 'done')::int AS done,
                    COUNT(*) FILTER (WHERE r.status = 'failed')::int AS failed,
                    COUNT(*) FILTER (WHERE r.status = 'running')::int AS running,
                    COUNT(*) FILTER (WHERE r.pay_with = 'credits')::int AS credit_runs,
                    COUNT(*) FILTER (WHERE r.pay_with = 'keys')::int AS key_runs,
                    COUNT(DISTINCT r.client_user_id)::int AS clients,
                    COUNT(*) FILTER (WHERE r.started_at >= date_trunc('month', NOW()))::int AS this_month,
                    COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'used'), 0) AS revenue,
                    COUNT(*) FILTER (WHERE c.status = 'refunded')::int AS refunded,
                    COALESCE(SUM(c.amount) FILTER (WHERE c.status = 'refunded'), 0) AS refunded_amount,
                    COALESCE(SUM(r.api_cost) FILTER (WHERE r.pay_with = 'credits'), 0) AS our_cost
             FROM marketplace_analyzer_runs r LEFT JOIN marketplace_analyzer_charges c ON c.id = r.charge_id`
        )).rows[0];

        res.json({
            price: (await billing.getPrices()).audit,
            stats: {
                ...t, revenue: Number(t.revenue), refunded_amount: Number(t.refunded_amount), our_cost: Math.round(Number(t.our_cost) * 100) / 100,
                margin: Math.round((Number(t.revenue) - Number(t.our_cost)) * 100) / 100
            },
            audits: rows.map(r => ({
                id: r.id, project_id: r.project_id, project_exists: r.project_exists, domain: r.domain,
                client: { id: r.client_user_id, name: r.client_name, email: r.client_email },
                pay_with: r.pay_with, price: num(r.price), charge_status: r.charge_status || null,
                status: r.status, error: r.error, cost: num(r.cost) === null ? null : Math.round(Number(r.cost) * 10000) / 10000,
                started_at: r.started_at, finished_at: r.finished_at
            })),
            pagination: { page, total, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) }
        });
    } catch (error) { next(error); }
};

/** @route PUT /admin/marketplace/audit-price { audit } – price of one full audit paid with credits */
const updatePrice = async (req, res, next) => {
    try {
        const prices = await billing.setPrices({ audit: req.body.audit });
        res.json({ message: `Full audit price set to $${prices.audit.toFixed(2)}`, price: prices.audit });
    } catch (error) {
        if (error.statusCode === 400) return res.status(400).json({ error: 'Validation Error', message: error.message });
        next(error);
    }
};

module.exports = { listAudits, updatePrice };
