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
const prSheets = require('../utils/prSheets');

const bad = (res, message, code = 400) => res.status(code).json({ error: 'Validation Error', message });
const text = (v, max = 255) => String(v ?? '').trim().slice(0, max);
const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = (n) => `$${Number(n || 0).toFixed(2)}`;
const STATUSES = ['placed', 'in_progress', 'delivered', 'cancelled'];
const MAX_QTY = 100; // PBN is priced per link – quantity = number of links
const MIN_PER_LINK_QTY = 5; // PBN: at least 5 links per order
const PR_WRITING_FEE = 5; // Press Release "Write the content for me" – per release
const isUrl = (v) => /^https?:\/\/[^\s/]+\.[^\s]+/i.test(String(v ?? '').trim());
/** Press Release extras as stored (cart + order rows) */
const PR_COLUMNS = ['content_by', 'doc_url', 'doc_name', 'brief', 'image_url', 'video_url', 'map_url', 'company'];
const JSON_COLUMNS = ['brief', 'company'];
/** Press Release company details (all required): body key → [label, max length] */
const COMPANY_FIELDS = {
    company_name: ['Company name', 200], company_phone: ['Phone', 40], contact_person: ['Contact person', 150],
    contact_email: ['Email', 200], company_website: ['Website', 500], company_address: ['Address', 500], company_country: ['Country', 80]
};
/** A PR column value ready for SQL (JSON columns stringified) */
const prSqlValue = (pr, k) => (JSON_COLUMNS.includes(k) && pr[k] ? JSON.stringify(pr[k]) : pr[k]);
const prFields = (r) => ({
    content_by: r.content_by || null, doc_url: r.doc_url || '', doc_name: r.doc_name || '',
    content_category: r.brief?.category || '', target_country: r.brief?.target_country || '', title_suggestion: r.brief?.title_suggestion || '',
    reference_url: r.brief?.reference_url || '', image_url: r.image_url || '', video_url: r.video_url || '', map_url: r.map_url || '',
    ...Object.fromEntries(Object.keys(COMPANY_FIELDS).map(k => [k, r.company?.[k] || '']))
});
/** Press Release distribution partner – the release goes to them by email ("Send to Rajbir") */
const PR_PARTNER = { name: 'Rajbir', email: process.env.PR_PARTNER_EMAIL || 'beingrajbhir@gmail.com' };
const prWritingFee = (contentBy, quantity) => (contentBy === 'us' ? PR_WRITING_FEE * quantity : 0);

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
    ...prFields(o), writing_fee: Number(o.writing_fee || 0),
    report: o.status === 'delivered' ? (o.report || null) : null, report_note: o.status === 'delivered' ? (o.report_note || '') : '',
    report_sheet_url: o.status === 'delivered' ? (o.partner_sheet_url || '') : '',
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

const PRO_REQUIRED = () => ({ error: 'Pro Required', code: 'pro_required', message: `Add $${plans.PRO_PRICE} to your wallet to unlock Pro and place your order` });

/** Checks one package line (cart or direct order) → { error } or { p, quantity, target, keywords, anchors, notes, total } */
const readPackageInput = async (body) => {
    await pk.ensureSchema();
    const p = await pk.get(String(body.code || body.package_code || ''));
    if (!p || !p.active) return { error: 'This package is not available' };
    const quantity = Math.min(MAX_QTY, Math.max(1, parseInt(body.quantity) || 1));
    if (p.per_link && quantity < MIN_PER_LINK_QTY) return { error: `${p.name}: the minimum is ${MIN_PER_LINK_QTY} links` };
    const target = text(body.target_url, 1000);
    if (!/^https?:\/\/[^\s/]+\.[^\s]+/i.test(target)) return { error: 'Enter the full page URL the links should point to (https://…)' };
    const keywords = text(body.keywords, 2000);
    const anchors = text(body.anchors, 2000);
    // Keywords are no longer asked on LinkBrain; anchors are optional (our team picks them if blank)
    const pr = Object.fromEntries(PR_COLUMNS.map(k => [k, null]));
    if (p.category === 'press_release') {
        const ref = text(body.reference_url, 1000);
        if (ref && !isUrl(ref)) return { error: 'Reference link must start with http:// or https://' };
        if (body.content_by === 'client') {
            const doc = text(body.doc_url, 1000);
            if (!isUrl(doc)) return { error: 'Please upload your press release or paste a Google Doc link' };
            pr.doc_url = doc;
            pr.doc_name = text(body.doc_name, 200) || null;
            pr.brief = ref ? { reference_url: ref } : null;
        } else if (body.content_by === 'us') {
            const category = text(body.content_category, 100);
            if (!category) return { error: 'Please choose a category' };
            const country = text(body.target_country, 60);
            if (!country) return { error: 'Please choose the target audience country' };
            pr.brief = { category, target_country: country, title_suggestion: text(body.title_suggestion, 200), reference_url: ref };
        } else {
            return { error: 'Please choose who provides the content' };
        }
        pr.content_by = body.content_by;
        pr.image_url = text(body.image_url, 1000);
        if (!isUrl(pr.image_url)) return { error: 'Please add a public image link (https://…)' };
        pr.video_url = text(body.video_url, 1000) || null;
        if (pr.video_url && !isUrl(pr.video_url)) return { error: 'Video link must start with http:// or https://' };
        pr.map_url = text(body.map_url, 1000) || null;
        if (pr.map_url && !isUrl(pr.map_url)) return { error: 'Map link must start with http:// or https://' };
        pr.company = {};
        for (const [k, [label, max]] of Object.entries(COMPANY_FIELDS)) {
            pr.company[k] = text(body[k], max);
            if (!pr.company[k]) return { error: `Please enter the ${label.toLowerCase()} (company details)` };
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pr.company.contact_email)) return { error: 'Please enter a valid email (company details)' };
        if (!isUrl(pr.company.company_website)) return { error: 'Company website must start with http:// or https://' };
        if (pr.company.company_phone.replace(/\D/g, '').length < 6) return { error: 'Please enter a valid phone number (company details)' };
    }
    const writingFee = prWritingFee(pr.content_by, quantity);
    return { p, quantity, target, keywords, anchors, notes: text(body.notes, 3000), pr, writingFee,
        total: Math.round((p.price * quantity + writingFee) * 100) / 100 };
};

/** Inside the checkout transaction (wallet already locked + charged by the caller): the order row + its wallet line */
const createPackageOrder = async (client, { marketplace, clientId, walletId, input }) => {
    const { p, quantity, target, keywords, anchors, notes, total, pr, writingFee } = input;
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const number = `PK-${day}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const o = (await client.query(
        `INSERT INTO marketplace_package_orders (marketplace, client_user_id, order_number, package_code, package_name, category, quantity, unit_price, total_price,
                                                 target_url, keywords, anchors, notes, writing_fee, ${PR_COLUMNS.join(', ')})
         VALUES (${Array.from({ length: 14 + PR_COLUMNS.length }, (_, i) => `$${i + 1}`).join(',')}) RETURNING *`,
        [marketplace, clientId, number, p.code, p.name, p.category, quantity, p.price, total, target, keywords || null, anchors || null, notes || null,
            writingFee, ...PR_COLUMNS.map(k => prSqlValue(pr, k))]
    )).rows[0];
    await client.query(
        `INSERT INTO wallet_histories (wallet_id, type, price, remarks, status, created_at, updated_at, approved_date)
         VALUES ($1,'Debit',$2,$3,1,NOW(),NOW(),NOW())`,
        [walletId, total, `Package order ${number} (${quantity} × ${p.name}${writingFee ? ', content writing' : ''})`]
    );
    return { ...o, delivery_days: p.delivery_days };
};

/** After the money moved: confirmation email to the client + a notification to every admin / manager */
const announcePackageOrders = async (clientUser, marketplace, orders) => {
    if (!orders.length) return;
    const brand = getBrand(marketplace);
    const lines = orders.map(o => `<tr><td>${o.order_number}</td><td>${o.quantity} × ${esc(o.package_name)}</td><td>about ${o.delivery_days || 7} days</td><td>${money(o.total_price)}</td></tr>`).join('');
    sendEmail(clientUser.email, `${orders.length === 1 ? `Order ${orders[0].order_number}` : `${orders.length} package orders`} received – ${brand.name}`, `
        <h2>Thank you, ${esc(clientUser.name || '')}!</h2>
        <p>We received your package order${orders.length > 1 ? 's' : ''}. Our team has started – we'll email you the report as soon as each one is delivered.</p>
        <div class="table-wrap"><table><thead><tr><th>Order</th><th>Package</th><th>Delivery</th><th>Total</th></tr></thead><tbody>${lines}</tbody></table></div>
        <a href="${brand.url}/orders" class="btn">View my orders →</a>`, { brand }).catch(() => {});
    const staff = (await query(`SELECT id FROM users WHERE LOWER(role) IN ('admin', 'manager') AND COALESCE(status, 1) = 1`)).rows;
    for (const o of orders) for (const s of staff) notify(s.id, 'package_order', { title: 'New package order', message: `${o.order_number}: ${o.quantity} × ${o.package_name} (${money(o.total_price)})`, package_order_id: o.id });
};

/** The client's packages waiting in the cart (priced now – an inactive package can't be checked out) */
const cartPackages = async (clientId) => {
    await pk.ensureSchema();
    const rows = (await query(`SELECT * FROM marketplace_cart_packages WHERE client_user_id = $1 ORDER BY created_at, id`, [clientId])).rows;
    const out = [];
    for (const r of rows) {
        const p = await pk.get(r.package_code);
        const available = !!(p && p.active);
        out.push({
            id: r.id, code: r.package_code, name: p?.name || r.package_code, category: p?.category || null,
            category_name: pk.CATEGORIES[p?.category]?.name || '', per_link: !!p?.per_link, delivery_days: p?.delivery_days || null,
            quantity: r.quantity, unit_price: available ? p.price : null, writing_fee: prWritingFee(r.content_by, r.quantity),
            price: available ? Math.round((p.price * r.quantity + prWritingFee(r.content_by, r.quantity)) * 100) / 100 : null,
            target_url: r.target_url, keywords: r.keywords || '', anchors: r.anchors || '', notes: r.notes || '', ...prFields(r), available
        });
    }
    return out;
};

/**
 * @route POST /api/marketplace/:marketplace/packages/order { code, quantity, target_url, keywords, anchors, notes }
 * Direct order (older clients). The storefront now adds packages to the cart and pays them in the normal checkout.
 */
const orderPackage = async (req, res, next) => {
    try {
        const clientId = req.client.id;
        if (!(await plans.isPro(clientId))) return res.status(403).json(PRO_REQUIRED());
        const input = await readPackageInput(req.body);
        if (input.error) return bad(res, input.error);
        const result = await transaction(async (client) => {
            const wallet = (await client.query(`SELECT id, balance FROM wallets WHERE user_id = $1 ORDER BY id DESC LIMIT 1 FOR UPDATE`, [clientId])).rows[0];
            if (!wallet || Number(wallet.balance) + 1e-9 < input.total) {
                const e = new Error(`Not enough balance: this order is ${money(input.total)}, your wallet has ${money(wallet?.balance)}. Please add funds.`);
                e.statusCode = 400;
                throw e;
            }
            await client.query(`UPDATE wallets SET balance = balance - $1, updated_at = NOW() WHERE id = $2`, [input.total, wallet.id]);
            const order = await createPackageOrder(client, { marketplace: req.params.marketplace, clientId, walletId: wallet.id, input });
            return { order, balance: Number(wallet.balance) - input.total };
        });
        await announcePackageOrders(req.client, req.params.marketplace, [result.order]);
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
    updated_by_name: o.updated_by_name || null, updated_at: o.updated_at,
    partner_doc_url: o.partner_doc_url || '', partner_sent_to: o.partner_sent_to || '', partner_sent_at: o.partner_sent_at || null, partner_name: PR_PARTNER.name,
    partner_sheet_url: o.partner_sheet_url || '', partner_done_at: o.partner_done_at || null, sheets_enabled: prSheets.configured(),
    ready_for_review: o.status === 'in_progress' && !!o.partner_done_at });
const getStaffOrder = async (id) => (await query(`${STAFF_SELECT} WHERE o.id = $1`, [parseInt(id) || 0])).rows[0];

/** In progress and the partner clicked Done in the email – waiting for the manager to review + deliver */
const READY_SQL = `(o.status = 'in_progress' AND o.partner_done_at IS NOT NULL)`;

/** @route GET /api/admin|manager/package-orders?status&search&page  (status: a status, 'ready' or 'needs_action') */
const listOrders = async (req, res, next) => {
    try {
        await pk.ensureSchema();
        const page = Math.max(1, parseInt(req.query.page) || 1);
        const limit = 25;
        const params = [];
        const where = [];
        if (STATUSES.includes(req.query.status)) { params.push(req.query.status); where.push(`o.status = $${params.length}`); }
        else if (req.query.status === 'ready') where.push(READY_SQL);
        else if (req.query.status === 'needs_action') where.push(`(o.status = 'placed' OR ${READY_SQL})`);
        const s = text(req.query.search, 100);
        if (s) { params.push(`%${s}%`); where.push(`(o.order_number ILIKE $${params.length} OR o.target_url ILIKE $${params.length} OR u.name ILIKE $${params.length} OR u.email ILIKE $${params.length} OR o.package_name ILIKE $${params.length})`); }
        const w = where.length ? ` WHERE ${where.join(' AND ')}` : '';
        const total = parseInt((await query(`SELECT COUNT(*) AS c FROM (${STAFF_SELECT}${w}) x`, params)).rows[0].c);
        const rows = (await query(
            `${STAFF_SELECT}${w} ORDER BY CASE o.status WHEN 'placed' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, o.created_at DESC
             LIMIT ${limit} OFFSET ${(page - 1) * limit}`, params
        )).rows;
        const counts = Object.fromEntries((await query(`SELECT status, COUNT(*)::int AS c FROM marketplace_package_orders GROUP BY status`)).rows.map(r => [r.status, r.c]));
        const ready = (await query(`SELECT COUNT(*)::int AS c FROM marketplace_package_orders o WHERE ${READY_SQL}`)).rows[0].c;
        res.json({
            orders: rows.map(staffRow), counts: Object.fromEntries(STATUSES.map(k => [k, counts[k] || 0])),
            extra_counts: { ready, needs_action: (counts.placed || 0) + ready },
            pagination: { page, limit, total, totalPages: Math.ceil(total / limit) }
        });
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
            if (o.partner_sheet_id && prSheets.configured()) {
                await prSheets.shareView(o.partner_sheet_id).catch(e => console.error('PR sheet share (view) failed:', o.order_number, e.message));
            }
            notify(o.client_user_id, 'package_delivered', { title: 'Your order is delivered', message: `${o.package_name} (${o.order_number}) – ${report.rows.length} links in your report.`, package_order_id: o.id });
            sendEmail(o.client_email, `✅ ${o.package_name} delivered – ${brand.name}`, `
                <h2>Your order is ready${o.client_name ? `, ${esc(o.client_name)}` : ''}!</h2>
                <p>We delivered <strong>${esc(o.package_name)}</strong> (order <strong>${o.order_number}</strong>) for <strong>${esc(o.target_url)}</strong>.
                   Your report has <strong>${report.rows.length}</strong> live link${report.rows.length > 1 ? 's' : ''}.</p>
                ${o.partner_sheet_url ? `<p><strong>Report sheet:</strong> <a href="${esc(o.partner_sheet_url)}">${esc(o.partner_sheet_url)}</a></p>` : ''}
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

/** The email to the PR partner: title + doc link, the package's distribution points, then the order details */
const partnerEmailHtml = (o, title, doc, points, sheetUrl = '', doneUrl = '') => {
    const c = o.company || {};
    const b = o.brief || {};
    const link = (u) => (u ? `<a href="${esc(u)}">${esc(u)}</a>` : ''); // empty rows are left out
    const rows = [
        ['Order', o.order_number],
        ['Package', `Press Release – ${o.package_name}${o.quantity > 1 ? ` (× ${o.quantity})` : ''}`],
        ['Website / page the release is about', link(o.target_url), true],
        ['Brand name / anchor', o.anchors || '—'],
        ['Company name', c.company_name], ['Contact person', c.contact_person], ['Email', c.contact_email], ['Phone', c.company_phone],
        ['Company website', link(c.company_website), true], ['Country', c.company_country], ['Address', c.company_address],
        ['Category', b.category], ['Target audience', b.target_country],
        ['Image', link(o.image_url), true], ['Video', link(o.video_url), true], ['Map', link(o.map_url), true],
        ['Notes', o.notes]
    ].filter(([, v]) => v);
    return `
        <h2>${esc(title)}</h2>
        <p><strong>Doc link:</strong> <a href="${esc(doc)}">${esc(doc)}</a></p>
        ${points.length ? `<ul>${points.map(p => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
        ${sheetUrl ? `<p><strong>Report sheet:</strong> <a href="${esc(sheetUrl)}">${esc(sheetUrl)}</a></p>
        <p>Please add every published link to the sheet (column B, one per row). When you have finished, click Done:</p>
        <p><a href="${esc(doneUrl)}" class="btn">✅ Done – links added</a></p>` : ''}
        <h3>Order details</h3>
        <div class="table-wrap"><table><tbody>${rows.map(([k, v, html]) => `<tr><td><strong>${esc(k)}</strong></td><td>${html ? v : esc(v)}</td></tr>`).join('')}</tbody></table></div>`;
};

/**
 * @route POST /api/admin|manager/package-orders/:id/send-partner { title, doc_url }
 * Press Release: email the release (title + doc link) and the order details to our distribution partner.
 * Saves the title (in the report) + doc link, and moves a new order to "in progress". Can be sent again.
 */
const sendToPartner = async (req, res, next) => {
    try {
        await pk.ensureSchema();
        const o = await getStaffOrder(req.params.id);
        if (!o) return bad(res, 'Order not found', 404);
        if (o.category !== 'press_release') return bad(res, 'Only press release orders are sent to ' + PR_PARTNER.name);
        if (o.status === 'cancelled') return bad(res, 'This order was cancelled');
        const title = text(req.body.title, 300);
        if (!title) return bad(res, 'Enter the press release title');
        const doc = text(req.body.doc_url, 1000);
        if (!isUrl(doc)) return bad(res, 'Enter the doc link (https://…)');
        const features = (await pk.get(o.package_code))?.features || [];
        const points = [features.find(f => /digital journal|benzinga|ap news|fox/i.test(f)), features.find(f => /distributed to/i.test(f))].filter(Boolean);
        // Google Sheet for the published links (same sheet again on a re-send) + the Done link
        let sheet = null;
        const token = o.partner_token || crypto.randomBytes(24).toString('hex');
        if (prSheets.configured()) {
            try {
                sheet = await prSheets.createSheet({ sheet_id: o.partner_sheet_id || '', order_number: o.order_number, title,
                    package_name: `Press Release – ${o.package_name}`, doc_url: doc, partner_email: PR_PARTNER.email });
            } catch (e) { return bad(res, `The Google Sheet could not be created: ${e.message}`, 502); }
        }
        const doneUrl = sheet ? `${publicBase(req)}/api/public/pr-partner/${token}` : '';
        const sent = await sendEmail(PR_PARTNER.email, `Press release: ${title} (${o.order_number})`, partnerEmailHtml(o, title, doc, points, sheet?.url || '', doneUrl));
        if (!sent) return bad(res, `The email to ${PR_PARTNER.name} could not be sent – please try again`, 502);
        const report = { kind: 'pr', rows: [], ...(o.report || {}), title };
        await query(
            `UPDATE marketplace_package_orders SET report = $1, partner_doc_url = $2, partner_sent_to = $3, partner_sent_by = $4, partner_sent_at = NOW(),
                    partner_sheet_id = COALESCE($6, partner_sheet_id), partner_sheet_url = COALESCE($7, partner_sheet_url), partner_token = $8, partner_done_at = NULL,
                    status = CASE WHEN status = 'placed' THEN 'in_progress' ELSE status END, updated_by = $4, updated_at = NOW()
             WHERE id = $5`,
            [JSON.stringify(report), doc, PR_PARTNER.email, req.user.id, o.id, sheet?.id || null, sheet?.url || null, token]
        );
        res.json({ message: sheet ? `Sent to ${PR_PARTNER.name} with the Google Sheet` : `Sent to ${PR_PARTNER.name}`, order: staffRow(await getStaffOrder(o.id)) });
    } catch (error) { next(error); }
};

const publicBase = (req) => {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol).split(',')[0];
    return (process.env.PUBLIC_API_URL || `${proto}://${req.get('host')}`).replace(/\/+$/, '').replace(/\/api$/, '');
};

/** Read the published links from the partner's sheet into the report. Returns how many links were found (0 = none, nothing saved). */
const importPartnerSheet = async (o, markDone) => {
    const d = await prSheets.readSheet(o.partner_sheet_id);
    const urls = [...new Set((d.urls || []).map(u => text(u, 1000)).filter(u => /^https?:\/\/\S+$/i.test(u) && u !== o.partner_doc_url))].slice(0, 2000);
    if (!urls.length) return 0;
    const report = { kind: 'pr', ...(o.report || {}), title: o.report?.title || '', rows: urls.map(url => ({ url })) };
    await query(
        `UPDATE marketplace_package_orders SET report = $1, partner_done_at = CASE WHEN $2::boolean THEN NOW() ELSE partner_done_at END,
                status = CASE WHEN status = 'placed' THEN 'in_progress' ELSE status END, updated_at = NOW()
         WHERE id = $3 AND status IN ('placed', 'in_progress')`,
        [JSON.stringify(report), !!markDone, o.id]
    );
    return urls.length;
};

/** @route POST /api/admin|manager/package-orders/:id/import-sheet – read the links from the partner's Google Sheet now */
const importSheet = async (req, res, next) => {
    try {
        await pk.ensureSchema();
        const o = await getStaffOrder(req.params.id);
        if (!o) return bad(res, 'Order not found', 404);
        if (!['placed', 'in_progress'].includes(o.status)) return bad(res, 'This order is already closed');
        if (!o.partner_sheet_id) return bad(res, `Send it to ${PR_PARTNER.name} first – there is no sheet yet`);
        if (!prSheets.configured()) return bad(res, 'Google Sheets is not set up');
        let n;
        try { n = await importPartnerSheet(o, false); } catch (e) { return bad(res, `Could not read the sheet: ${e.message}`, 502); }
        if (!n) return bad(res, 'No links in the sheet yet');
        res.json({ message: `${n} link${n > 1 ? 's' : ''} read from the sheet`, order: staffRow(await getStaffOrder(o.id)) });
    } catch (error) { next(error); }
};

// ─── Partner "Done" page (public link in the partner's email) ─────────

const donePage = (res, code, heading, body) => res.status(code).type('html').send(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(heading)}</title>
<style>body{margin:0;padding:40px 16px;background:#f4f4f7;font-family:'Segoe UI',Arial,sans-serif;color:#1e293b}
.c{max-width:560px;margin:auto;background:#fff;border-radius:12px;padding:28px 32px;box-shadow:0 4px 24px rgba(0,0,0,.08)}
h1{font-size:22px;margin:0 0 12px}p{line-height:1.55}a{color:#2563eb;word-break:break-all}
button{background:#16a34a;color:#fff;border:0;border-radius:8px;padding:12px 24px;font-size:16px;font-weight:600;cursor:pointer}
.muted{color:#64748b;font-size:14px}</style></head><body><div class="c"><h1>${esc(heading)}</h1>${body}</div></body></html>`);

const partnerOrder = async (token) => {
    if (!/^[a-f0-9]{48}$/.test(String(token || ''))) return null;
    await pk.ensureSchema();
    return (await query(`SELECT * FROM marketplace_package_orders WHERE partner_token = $1`, [token])).rows[0] || null;
};
const sheetLine = (o) => (o.partner_sheet_url ? `<p>Sheet: <a href="${esc(o.partner_sheet_url)}">${esc(o.partner_sheet_url)}</a></p>` : '');
const closedPage = (res, o) => (o.status === 'cancelled'
    ? donePage(res, 200, 'Order cancelled', `<p>Order <strong>${esc(o.order_number)}</strong> was cancelled – nothing more to do.</p>`)
    : donePage(res, 200, 'Already delivered', `<p>Order <strong>${esc(o.order_number)}</strong> is already delivered. Thank you!</p>`));

/** @route GET /api/public/pr-partner/:token – asks to confirm (email scanners open links, so the change needs the button) */
const partnerDonePage = async (req, res, next) => {
    try {
        const o = await partnerOrder(req.params.token);
        if (!o) return donePage(res, 404, 'Link not valid', '<p>This link is not valid any more. Please use the newest email.</p>');
        if (!['placed', 'in_progress'].includes(o.status)) return closedPage(res, o);
        donePage(res, 200, `${o.order_number} – mark as done`, `
            <p><strong>${esc(o.report?.title || o.order_number)}</strong></p>${sheetLine(o)}
            <p>Have you added every published link to the sheet?</p>
            ${o.partner_done_at ? `<p class="muted">You already marked this done on ${new Date(o.partner_done_at).toUTCString()}. Click again if you added more links.</p>` : ''}
            <form method="post"><button type="submit">✅ Done – links added</button></form>`);
    } catch (error) { next(error); }
};

/** @route POST /api/public/pr-partner/:token – reads the sheet, saves the links, marks it ready for review */
const partnerDoneSubmit = async (req, res, next) => {
    try {
        const o = await partnerOrder(req.params.token);
        if (!o) return donePage(res, 404, 'Link not valid', '<p>This link is not valid any more. Please use the newest email.</p>');
        if (!['placed', 'in_progress'].includes(o.status)) return closedPage(res, o);
        if (!o.partner_sheet_id || !prSheets.configured()) return donePage(res, 400, 'No sheet', '<p>This order has no sheet. Please reply to the email instead.</p>');
        let n;
        try { n = await importPartnerSheet(o, true); } catch (e) {
            console.error('PR partner done – sheet read failed:', o.order_number, e.message);
            return donePage(res, 502, 'Please try again', `<p>We could not read the sheet just now. Please try again in a minute.</p>${sheetLine(o)}<form method="post"><button type="submit">Try again</button></form>`);
        }
        if (!n) return donePage(res, 200, 'No links found yet', `<p>We did not find any links in the sheet. Please add every published link in column B (one per row, starting with https://), then click Done again.</p>${sheetLine(o)}<form method="post"><button type="submit">✅ Done – links added</button></form>`);
        donePage(res, 200, 'Thank you!', `<p>We received <strong>${n}</strong> link${n > 1 ? 's' : ''} for order <strong>${esc(o.order_number)}</strong>. Our team will review and deliver it.</p>${sheetLine(o)}
            <p class="muted">Added more links later? Open the link in the email again and click Done.</p>`);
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

module.exports = {
    listPackages, orderPackage, myOrders, myOrder, listOrders, updateOrder, cancelOrder, sendToPartner, importSheet, partnerDonePage, partnerDoneSubmit, allPackages, updatePackage,
    // used by the cart + checkout (marketplaceController)
    readPackageInput, createPackageOrder, announcePackageOrders, cartPackages, clientRow, MAX_QTY, PR_COLUMNS, PR_WRITING_FEE, prSqlValue
};
