/**
 * Marketplace packages – PBN links and Press Release (see utils/packages.js).
 *
 * Client: browse packages → order (target URL, keywords / anchors, notes) → paid from the wallet (Pro, like site orders)
 *         → sees the status and, once delivered, the report (PBN: website, anchor, keyword, link URL · PR: published URLs).
 * Staff (admin + manager): Package Orders page → In progress → paste / upload the report → Deliver (client notified),
 *         or Cancel (money back to the wallet). Admin edits package prices / text.
 */
const crypto = require('crypto');
const { query, transaction } = require('../config/database');
const pk = require('../utils/packages');
const plans = require('../utils/marketplacePlan');
const { sendEmail } = require('../utils/emailService');
const { getBrand } = require('../utils/marketplace');
const { notifyRefund } = require('../utils/marketplaceNotify');

const bad = (res, message, code = 400) => res.status(code).json({ error: 'Validation Error', message });
const text = (v, max = 255) => String(v ?? '').trim().slice(0, max);
const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const STATUSES = ['placed', 'in_progress', 'delivered', 'cancelled'];
const MAX_QTY = 100; // PBN is priced per link – quantity = number of links

const notify = (userId, type, data) => query(
    `INSERT INTO notifications (id, type, notifiable_type, notifiable_id, data, created_at, updated_at)
     VALUES ($1, $2, 'App\\Models\\User', $3, $4, NOW(), NOW())`,
    [crypto.randomUUID(), type, userId, JSON.stringify(data)]
).catch(err => console.error('[Packages] notification failed:', err.message));

/** What the client sees (no staff fields) */
const clientRow = (o) => ({
    id: o.id, order_number: o.order_number, package_code: o.package_code, package_name: o.package_name, category: o.category,
    category_name: pk.CATEGORIES[o.category]?.name || o.category, quantity: o.quantity, unit_price: Number(o.unit_price), total_price: Number(o.total_price),
    target_url: o.target_url, keywords: o.keywords || '', anchors: o.anchors || '', notes: o.notes || '', status: o.status,
    report: o.status === 'delivered' ? (o.report || null) : null, report_note: o.status === 'delivered' ? (o.report_note || '') : '',
    delivered_at: o.delivered_at, cancelled_reason: o.status === 'cancelled' ? (o.cancelled_reason || '') : '', created_at: o.created_at
});

// ─── Client ──────────────────────────────────────────────────────────

/** @route GET /api/marketplace/:marketplace/packages */
const listPackages = async (req, res, next) => {
    try {
        const list = await pk.list();
        res.json({
            categories: Object.entries(pk.CATEGORIES).map(([key, c]) => ({ key, name: c.name, blurb: c.blurb, packages: list.filter(p => p.category === key) })).filter(c => c.packages.length),
            is_pro: await plans.isPro(req.client.id)
        });
    } catch (error) { next(error); }
};

/** @route POST /api/marketplace/:marketplace/packages/order { code, quantity, target_url, keywords, anchors, notes } */
const orderPackage = async (req, res, next) => {
    try {
        await pk.ensureSchema();
        const clientId = req.client.id;
        if (!(await plans.isPro(clientId))) {
            return res.status(403).json({ error: 'Pro Required', code: 'pro_required', message: `Add $${plans.PRO_PRICE} to your wallet to unlock Pro and place your order` });
        }
        const p = await pk.get(String(req.body.code || ''));
        if (!p || !p.active) return bad(res, 'This package is not available');
        const quantity = Math.min(MAX_QTY, Math.max(1, parseInt(req.body.quantity) || 1));
        const target = text(req.body.target_url, 1000);
        if (!/^https?:\/\/[^\s/]+\.[^\s]+/i.test(target)) return bad(res, 'Enter the full page URL the links should point to (https://…)');
        const keywords = text(req.body.keywords, 2000);
        const anchors = text(req.body.anchors, 2000);
        if (!keywords && !anchors) return bad(res, 'Enter your keywords or anchor texts');
        const notes = text(req.body.notes, 3000);
        const total = Math.round(p.price * quantity * 100) / 100;

        const result = await transaction(async (client) => {
            const wallet = (await client.query(`SELECT id, balance FROM wallets WHERE user_id = $1 ORDER BY id DESC LIMIT 1 FOR UPDATE`, [clientId])).rows[0];
            if (!wallet || Number(wallet.balance) + 1e-9 < total) {
                const e = new Error(`Not enough balance: this order is ${money(total)}, your wallet has ${money(wallet?.balance)}. Please add funds.`);
                e.statusCode = 400;
                throw e;
            }
            await client.query(`UPDATE wallets SET balance = balance - $1, updated_at = NOW() WHERE id = $2`, [total, wallet.id]);
            const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
            const number = `PK-${day}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
            const o = (await client.query(
                `INSERT INTO marketplace_package_orders (marketplace, client_user_id, order_number, package_code, package_name, category, quantity, unit_price, total_price,
                                                         target_url, keywords, anchors, notes)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
                [req.params.marketplace, clientId, number, p.code, p.name, p.category, quantity, p.price, total, target, keywords || null, anchors || null, notes || null]
            )).rows[0];
            await client.query(
                `INSERT INTO wallet_histories (wallet_id, type, price, remarks, status, created_at, updated_at, approved_date)
                 VALUES ($1,'Debit',$2,$3,1,NOW(),NOW(),NOW())`,
                [wallet.id, total, `Package order ${number} (${quantity} × ${p.name})`]
            );
            return { order: o, balance: Number(wallet.balance) - total };
        });

        const brand = getBrand(req.params.marketplace);
        sendEmail(req.client.email, `Order ${result.order.order_number} received – ${brand.name}`, `
            <h2>Thank you, ${esc(req.client.name || '')}!</h2>
            <p>We received your order <strong>${result.order.order_number}</strong>: <strong>${quantity} × ${esc(p.name)}</strong> (total <strong>${money(total)}</strong>).
               Our team has started on it – expected delivery in about ${p.delivery_days} days. We'll email you the report when it's ready.</p>
            <a href="${brand.url}/packages/orders/${result.order.id}" class="btn">View my order →</a>`, { brand }).catch(() => {});
        // tell the team
        const staff = (await query(`SELECT id FROM users WHERE LOWER(role) IN ('admin', 'manager') AND COALESCE(status, 1) = 1`)).rows;
        for (const s of staff) notify(s.id, 'package_order', { title: 'New package order', message: `${result.order.order_number}: ${quantity} × ${p.name} (${money(total)})`, package_order_id: result.order.id });

        res.status(201).json({ message: 'Order placed', order: clientRow(result.order), wallet_balance: Math.round(result.balance * 100) / 100 });
    } catch (error) {
        if (error.statusCode === 400) return bad(res, error.message);
        next(error);
    }
};

/** @route GET /api/marketplace/:marketplace/package-orders */
const myOrders = async (req, res, next) => {
    try {
        await pk.ensureSchema();
        const rows = (await query(`SELECT * FROM marketplace_package_orders WHERE client_user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 300`, [req.client.id])).rows;
        res.json({ orders: rows.map(clientRow) });
    } catch (error) { next(error); }
};

/** @route GET /api/marketplace/:marketplace/package-orders/:id */
const myOrder = async (req, res, next) => {
    try {
        await pk.ensureSchema();
        const o = (await query(`SELECT * FROM marketplace_package_orders WHERE id = $1 AND client_user_id = $2`, [parseInt(req.params.id) || 0, req.client.id])).rows[0];
        if (!o) return bad(res, 'Order not found', 404);
        res.json({ order: clientRow(o) });
    } catch (error) { next(error); }
};

// ─── Staff ───────────────────────────────────────────────────────────

const STAFF_SELECT = `SELECT o.*, u.name AS client_name, u.email AS client_email, s.name AS updated_by_name
                      FROM marketplace_package_orders o LEFT JOIN users u ON u.id = o.client_user_id LEFT JOIN users s ON s.id = o.updated_by`;
const staffRow = (o) => ({ ...clientRow(o), report: o.report || null, report_note: o.report_note || '', cancelled_reason: o.cancelled_reason || '',
    client_id: o.client_user_id, client_name: o.client_name, client_email: o.client_email, marketplace: o.marketplace,
    updated_by_name: o.updated_by_name || null, updated_at: o.updated_at });
const getStaffOrder = async (id) => (await query(`${STAFF_SELECT} WHERE o.id = $1`, [parseInt(id) || 0])).rows[0];

/** @route GET /api/admin|manager/package-orders?status&search&page */
const listOrders = async (req, res, next) => {
    try {
        await pk.ensureSchema();
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = 25;
        const params = [];
        const where = [];
        if (STATUSES.includes(req.query.status)) { params.push(req.query.status); where.push(`o.status = $${params.length}`); }
        const s = text(req.query.search, 100);
        if (s) { params.push(`%${s}%`); where.push(`(o.order_number ILIKE $${params.length} OR o.target_url ILIKE $${params.length} OR u.name ILIKE $${params.length} OR u.email ILIKE $${params.length} OR o.package_name ILIKE $${params.length})`); }
        const w = where.length ? ` WHERE ${where.join(' AND ')}` : '';
        const total = parseInt((await query(`SELECT COUNT(*) AS c FROM (${STAFF_SELECT}${w}) x`, params)).rows[0].c);
        const rows = (await query(
            `${STAFF_SELECT}${w} ORDER BY CASE o.status WHEN 'placed' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, o.created_at DESC
             LIMIT ${limit} OFFSET ${(page - 1) * limit}`, params
        )).rows;
        const counts = Object.fromEntries((await query(`SELECT status, COUNT(*)::int AS c FROM marketplace_package_orders GROUP BY status`)).rows.map(r => [r.status, r.c]));
        res.json({ orders: rows.map(staffRow), counts: Object.fromEntries(STATUSES.map(k => [k, counts[k] || 0])), pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } });
    } catch (error) { next(error); }
};

/** Clean a report sent by staff: PBN rows { website, anchor, keyword, url } or PR { title, rows: [{ url }] } */
const cleanReport = (raw, category) => {
    const kind = pk.CATEGORIES[category]?.report || 'pbn';
    const rows = (Array.isArray(raw?.rows) ? raw.rows : []).slice(0, 2000).map(r => (kind === 'pr'
        ? { url: text(r?.url, 1000) }
        : { website: text(r?.website, 300), anchor: text(r?.anchor, 300), keyword: text(r?.keyword, 300), url: text(r?.url, 1000) }))
        .filter(r => /^https?:\/\//i.test(r.url));
    return { kind, title: text(raw?.title, 300), rows };
};

/**
 * @route PUT /api/admin|manager/package-orders/:id { status?: 'in_progress'|'placed', report?, report_note?, deliver?: true }
 * Save progress / the report; deliver = report goes to the client (needs at least one link).
 */
const updateOrder = async (req, res, next) => {
    try {
        await pk.ensureSchema();
        const o = await getStaffOrder(req.params.id);
        if (!o) return bad(res, 'Order not found', 404);
        if (o.status === 'cancelled') return bad(res, 'This order was cancelled');
        const b = req.body;
        const report = b.report !== undefined ? cleanReport(b.report, o.category) : o.report;
        const note = b.report_note !== undefined ? text(b.report_note, 3000) : o.report_note;
        let status = ['placed', 'in_progress'].includes(b.status) && o.status !== 'delivered' ? b.status : o.status;
        if (b.deliver) {
            if (!report?.rows?.length) return bad(res, 'Add the delivered links (the report) before delivering');
            status = 'delivered';
        }
        await query(
            `UPDATE marketplace_package_orders SET status = $1::varchar, report = $2, report_note = $3, updated_by = $4, updated_at = NOW(),
                    delivered_at = CASE WHEN $1::varchar = 'delivered' AND delivered_at IS NULL THEN NOW() ELSE delivered_at END
             WHERE id = $5`,
            [status, report ? JSON.stringify(report) : null, note || null, req.user.id, o.id]
        );
        if (b.deliver && o.status !== 'delivered') {
            const brand = getBrand(o.marketplace);
            notify(o.client_user_id, 'package_delivered', { title: 'Your order is delivered', message: `${o.package_name} (${o.order_number}) – ${report.rows.length} links in your report.`, package_order_id: o.id });
            sendEmail(o.client_email, `✅ ${o.package_name} delivered – ${brand.name}`, `
                <h2>Your order is ready${o.client_name ? `, ${esc(o.client_name)}` : ''}!</h2>
                <p>We delivered <strong>${esc(o.package_name)}</strong> (order <strong>${o.order_number}</strong>) for <strong>${esc(o.target_url)}</strong>.
                   Your report has <strong>${report.rows.length}</strong> live link${report.rows.length > 1 ? 's' : ''}.</p>
                <a href="${brand.url}/packages/orders/${o.id}" class="btn">View the report →</a>`, { brand }).catch(() => {});
        }
        res.json({ message: b.deliver ? 'Delivered – the client can see the report now' : 'Saved', order: staffRow(await getStaffOrder(o.id)) });
    } catch (error) { next(error); }
};

/** @route POST /api/admin|manager/package-orders/:id/cancel { reason } – refunds the full amount to the client's wallet */
const cancelOrder = async (req, res, next) => {
    try {
        await pk.ensureSchema();
        const reason = text(req.body.reason, 1000);
        if (!reason) return bad(res, 'Please write why the order is cancelled (the client sees it)');
        const done = await transaction(async (c) => {
            const o = (await c.query(`SELECT * FROM marketplace_package_orders WHERE id = $1 FOR UPDATE`, [parseInt(req.params.id) || 0])).rows[0];
            if (!o) return { error: 'Order not found', code: 404 };
            if (['cancelled', 'delivered'].includes(o.status)) return { error: `This order is already ${o.status}` };
            const wallet = (await c.query(`SELECT id FROM wallets WHERE user_id = $1 ORDER BY id DESC LIMIT 1 FOR UPDATE`, [o.client_user_id])).rows[0];
            if (!wallet) return { error: 'The client has no wallet' };
            await c.query(`UPDATE wallets SET balance = balance + $1, updated_at = NOW() WHERE id = $2`, [o.total_price, wallet.id]);
            await c.query(
                `INSERT INTO wallet_histories (wallet_id, type, price, remarks, status, created_at, updated_at, approved_date)
                 VALUES ($1,'Credit',$2,$3,1,NOW(),NOW(),NOW())`,
                [wallet.id, o.total_price, `Refund – package order ${o.order_number} cancelled`]
            );
            await c.query(`UPDATE marketplace_package_orders SET status = 'cancelled', cancelled_reason = $1, updated_by = $2, updated_at = NOW() WHERE id = $3`, [reason, req.user.id, o.id]);
            return { o };
        });
        if (done.error) return bad(res, done.error, done.code || 400);
        notifyRefund({ clientUserId: done.o.client_user_id, amount: Number(done.o.total_price), reason, what: `${done.o.package_name} (${done.o.order_number})` });
        res.json({ message: `Cancelled – ${money(done.o.total_price)} refunded to the client's wallet`, order: staffRow(await getStaffOrder(done.o.id)) });
    } catch (error) { next(error); }
};

/** @route GET /api/admin|manager/packages – every package incl. inactive */
const allPackages = async (req, res, next) => {
    try { res.json({ packages: await pk.list({ all: true }), categories: pk.CATEGORIES }); } catch (error) { next(error); }
};

/** @route PUT /api/admin/packages/:code { name, price, links, delivery_days, features, active } – admin only */
const updatePackage = async (req, res, next) => {
    try {
        const p = await pk.get(req.params.code);
        if (!p) return bad(res, 'Package not found', 404);
        const b = req.body;
        const price = b.price !== undefined ? Math.round(Number(b.price) * 100) / 100 : p.price;
        if (!(price > 0 && price <= 100000)) return bad(res, 'Enter a price between $0.01 and $100,000');
        const features = Array.isArray(b.features) ? b.features.map(f => text(f, 200)).filter(Boolean).slice(0, 12) : p.features;
        await query(
            `UPDATE marketplace_packages SET name = $1, price = $2, links = $3, delivery_days = $4, features = $5, active = $6, updated_by = $7, updated_at = NOW() WHERE code = $8`,
            [text(b.name ?? p.name, 150) || p.name, price, Math.max(1, parseInt(b.links ?? p.links) || p.links), Math.max(1, parseInt(b.delivery_days ?? p.delivery_days) || p.delivery_days),
                JSON.stringify(features), b.active !== undefined ? !!b.active : p.active, req.user.id, p.code]
        );
        res.json({ message: 'Package saved', package: await pk.get(p.code) });
    } catch (error) { next(error); }
};

module.exports = { listPackages, orderPackage, myOrders, myOrder, listOrders, updateOrder, cancelOrder, allPackages, updatePackage };
