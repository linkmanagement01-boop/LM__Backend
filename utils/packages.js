/**
 * Link packages sold on the marketplace and used in Client Analyzer plans: PBN links and Press Release.
 * Delivered by our team (admin uploads the report); prices are editable by admin (Marketplace → Package Orders → Packages).
 *
 * Tables: marketplace_packages (catalog, seeded once), marketplace_package_orders (client orders, paid from the wallet).
 */
const { query } = require('../config/database');

const CATEGORIES = {
    pbn_network: { name: 'Premium PBN Network', short: 'PBN Network', report: 'pbn', blurb: 'Contextual links from our vetted DA 20+ network – sites with real history, clean structure and human-checked content. Buy one to test, or in bulk for competitive pages.' },
    pbn_niche: { name: 'Niche PBN Links', short: 'Niche PBN', report: 'pbn', blurb: '5 permanent homepage links per package on zero-footprint sites (unique IPs, controlled outbound links, max 1 external link per post). Grey niches covered.' },
    press_release: { name: 'Press Release', short: 'Press Release', report: 'pr', blurb: 'A ~1,000-word press release written and distributed to 300–350 news and media placements, with a full published-URL report.' }
};

/** Seed catalog (first start only – after that admin edits prices / text) */
const SEED = [
    { code: 'pbn-net-basic', category: 'pbn_network', tier: 'Basic', name: '1 × Premium PBN Link', price: 9, links: 1, delivery_days: 10, sort: 1,
        features: ['1 placement to test us – zero risk', 'DA 20+ site from our vetted network', 'Human-checked content', 'Live URL delivered', '1 revision'] },
    { code: 'pbn-net-standard', category: 'pbn_network', tier: 'Standard', name: '20 × Premium PBN Links', price: 162, links: 20, delivery_days: 10, sort: 2,
        features: ['20 × DA 20+ network sites', 'Each on a site with real history and clean structure', 'Natural anchors', 'Human-checked content', 'Live URLs in your report', 'Best for a competitive page', '1 revision'] },
    { code: 'pbn-net-premium', category: 'pbn_network', tier: 'Premium', name: '50 × Premium PBN Links', price: 365, links: 50, delivery_days: 10, sort: 3,
        features: ['50 × DA 20+ network sites', 'Controlled, relevant links', 'Best value per link', 'Live URLs in your report', '1 revision'] },
    { code: 'pbn-niche-basic', category: 'pbn_niche', tier: 'Basic', name: '5 Permanent PBN Links – DA 20+', price: 75, links: 5, delivery_days: 7, sort: 4,
        features: ['5 permanent PBN links', 'DA 20+ (Domain Authority)', 'Multi-niche sites', 'Do-follow backlinks', '100% unique, original, relevant content'] },
    { code: 'pbn-niche-standard', category: 'pbn_niche', tier: 'Standard', name: '5 Permanent PBN Links – DA 50+', price: 99, links: 5, delivery_days: 7, sort: 5,
        features: ['5 permanent PBN links', 'DA 50+ (Domain Authority)', 'Multi-niche sites', 'Do-follow backlinks', '100% unique, original, relevant content'] },
    { code: 'pbn-niche-premium', category: 'pbn_niche', tier: 'Premium', name: '5 Niche-Relevant PBN Links – DA 50+', price: 125, links: 5, delivery_days: 7, sort: 6,
        features: ['5 permanent PBN links', 'DA 50+ (Domain Authority)', 'Niche-relevant sites', 'Do-follow backlinks', '100% unique, original, relevant content'] },
    { code: 'pr-1000', category: 'press_release', tier: 'Standard', name: 'Press Release + 1,000-Word Article', price: 95, links: 300, delivery_days: 10, sort: 7,
        features: ['Press release article, about 1,000 words', 'Distributed to 300–350 placement URLs', 'Published URL report', 'Delivered in 7–10 days'] }
];

let ready = null;
const ensureSchema = () => (ready = ready || (async () => {
    await query(`
        CREATE TABLE IF NOT EXISTS marketplace_packages (
            code VARCHAR(40) PRIMARY KEY,
            category VARCHAR(30) NOT NULL,
            tier VARCHAR(20) NOT NULL,
            name VARCHAR(150) NOT NULL,
            price NUMERIC(10,2) NOT NULL,
            links INT NOT NULL DEFAULT 1,
            delivery_days INT NOT NULL DEFAULT 7,
            features JSONB NOT NULL DEFAULT '[]',
            active BOOLEAN NOT NULL DEFAULT TRUE,
            sort INT NOT NULL DEFAULT 0,
            updated_by INT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
    for (const p of SEED) {
        await query(
            `INSERT INTO marketplace_packages (code, category, tier, name, price, links, delivery_days, features, sort)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (code) DO NOTHING`,
            [p.code, p.category, p.tier, p.name, p.price, p.links, p.delivery_days, JSON.stringify(p.features), p.sort]
        );
    }
    await query(`
        CREATE TABLE IF NOT EXISTS marketplace_package_orders (
            id SERIAL PRIMARY KEY,
            marketplace VARCHAR(30) NOT NULL,
            client_user_id INT NOT NULL,
            order_number VARCHAR(40) NOT NULL,
            package_code VARCHAR(40) NOT NULL,
            package_name VARCHAR(150) NOT NULL,
            category VARCHAR(30) NOT NULL,
            quantity INT NOT NULL DEFAULT 1,
            unit_price NUMERIC(10,2) NOT NULL,
            total_price NUMERIC(10,2) NOT NULL,
            target_url TEXT NOT NULL,
            keywords TEXT,
            anchors TEXT,
            notes TEXT,
            status VARCHAR(20) NOT NULL DEFAULT 'placed',   -- placed | in_progress | delivered | cancelled
            report JSONB,                                    -- { kind: 'pbn'|'pr', title?, rows: [...] }
            report_note TEXT,
            delivered_at TIMESTAMPTZ,
            cancelled_reason TEXT,
            updated_by INT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
    await query(`CREATE INDEX IF NOT EXISTS mp_pkg_orders_client_idx ON marketplace_package_orders (client_user_id, created_at DESC)`);
    await query(`CREATE INDEX IF NOT EXISTS mp_pkg_orders_status_idx ON marketplace_package_orders (status, created_at DESC)`);
})().catch(err => { ready = null; throw err; }));

const rowOut = (p) => ({
    code: p.code, category: p.category, category_name: CATEGORIES[p.category]?.name || p.category, tier: p.tier, name: p.name,
    price: Number(p.price), links: p.links, delivery_days: p.delivery_days, features: p.features || [], active: p.active, sort: p.sort
});

/** All packages (active only unless all = true), in display order */
const list = async ({ all = false } = {}) => {
    await ensureSchema();
    return (await query(`SELECT * FROM marketplace_packages ${all ? '' : 'WHERE active'} ORDER BY sort, code`)).rows.map(rowOut);
};
const get = async (code) => {
    await ensureSchema();
    const r = (await query(`SELECT * FROM marketplace_packages WHERE code = $1`, [code])).rows[0];
    return r ? rowOut(r) : null;
};

module.exports = { ensureSchema, list, get, CATEGORIES };
