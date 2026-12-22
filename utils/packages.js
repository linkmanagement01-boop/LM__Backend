/**
 * Link packages sold on the marketplace and used in Client Analyzer plans: PBN links and Press Release.
 * Delivered by our team (admin uploads the report); prices are editable by admin (Marketplace → Package Orders → Packages).
 *
 * Tables: marketplace_packages (catalog, seeded once), marketplace_package_orders (client orders, paid from the wallet).
 */
const { query } = require('../config/database');

const CATEGORIES = {
    // per_link: the price is for ONE link – the client picks how many (quantity = number of links)
    pbn: { name: 'PBN Links', short: 'PBN', report: 'pbn', per_link: true, blurb: 'Permanent do-follow links from our private blog network – unique content, unique IPs and zero footprints. Priced per link: choose how many you need.' },
    press_release: { name: 'Press Release', short: 'Press Release', report: 'pr', blurb: 'Up to 700 words of unique, optimized content, approved by you before syndication, then distributed to 400+ media sites with up to 2 contextual links.' },
    // Retired (Dec 2026) – kept only so older orders still show their category name
    pbn_network: { name: 'Premium PBN Network', short: 'PBN Network', report: 'pbn', blurb: '' },
    pbn_niche: { name: 'Niche PBN Links', short: 'Niche PBN', report: 'pbn', blurb: '' }
};

const PBN_FEATURES = (da, sites) => [`DA ${da}+ (Domain Authority)`, sites, 'Do-follow link', 'Unique content', "Hosted on unique IP's", 'Zero footprints', 'Permanent post', '100% safe'];
const PR_FEATURES = (outlets) => ['Up to 700 words of unique content', 'Approval before syndication', outlets, 'Distributed to 400+ media sites', 'Up to 2 contextual links', 'Optimized content & titles', 'NAP, bio and logo included'];

/** Seed catalog (inserted once – after that admin edits prices / text) */
const SEED = [
    { code: 'pbn-budget', category: 'pbn', tier: 'Budget', name: 'Budget PBN Links', price: 15, links: 1, delivery_days: 7, sort: 1, features: PBN_FEATURES(30, 'From multi-niche sites') },
    { code: 'pbn-advanced', category: 'pbn', tier: 'Advanced', name: 'Advanced PBN Links', price: 20, links: 1, delivery_days: 7, sort: 2, features: PBN_FEATURES(50, 'From multi-niche sites') },
    { code: 'pbn-premium', category: 'pbn', tier: 'Premium', name: 'Premium PBN Links', price: 25, links: 1, delivery_days: 7, sort: 3, features: PBN_FEATURES(50, 'From niche-relevant sites') },
    { code: 'pr-popular', category: 'press_release', tier: 'Popular', name: 'Popular', price: 99, links: 400, delivery_days: 10, sort: 4, features: PR_FEATURES('Digital Journal') },
    { code: 'pr-authority', category: 'press_release', tier: 'Authority', name: 'Authority', price: 155, links: 400, delivery_days: 10, sort: 5, features: PR_FEATURES('Digital Journal and Benzinga') },
    { code: 'pr-ultimate', category: 'press_release', tier: 'Ultimate', name: 'Ultimate', price: 255, links: 400, delivery_days: 10, sort: 6, features: PR_FEATURES('Digital Journal, Benzinga, AP News and Fox affiliate') }
];
/** Old packages – switched off (not deleted: older orders and plans still point at them) */
const RETIRED = ['pbn-net-basic', 'pbn-net-standard', 'pbn-net-premium', 'pbn-niche-basic', 'pbn-niche-standard', 'pbn-niche-premium', 'pr-1000'];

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
    await query(`UPDATE marketplace_packages SET active = FALSE, updated_at = NOW() WHERE code = ANY($1) AND active`, [RETIRED]);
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
    // Press Release: the release (title + doc) sent to our distribution partner
    await query(`
        ALTER TABLE marketplace_package_orders
            ADD COLUMN IF NOT EXISTS partner_doc_url TEXT,
            ADD COLUMN IF NOT EXISTS partner_sent_to TEXT,
            ADD COLUMN IF NOT EXISTS partner_sent_by INT,
            ADD COLUMN IF NOT EXISTS partner_sent_at TIMESTAMPTZ,
            ADD COLUMN IF NOT EXISTS partner_sheet_id TEXT,
            ADD COLUMN IF NOT EXISTS partner_sheet_url TEXT,
            ADD COLUMN IF NOT EXISTS partner_token TEXT,
            ADD COLUMN IF NOT EXISTS partner_done_at TIMESTAMPTZ`);
    await query(`CREATE INDEX IF NOT EXISTS mp_pkg_orders_partner_token_idx ON marketplace_package_orders (partner_token)`);
    // Packages wait in the cart next to sites and are paid in the same checkout
    await query(`
        CREATE TABLE IF NOT EXISTS marketplace_cart_packages (
            id SERIAL PRIMARY KEY,
            client_user_id INT NOT NULL,
            package_code VARCHAR(40) NOT NULL,
            quantity INT NOT NULL DEFAULT 1,
            target_url TEXT NOT NULL,
            keywords TEXT,
            anchors TEXT,
            notes TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
    await query(`CREATE INDEX IF NOT EXISTS mp_cart_packages_client_idx ON marketplace_cart_packages (client_user_id, created_at)`);
    // Press Release: who writes it (client doc / we write it) + media links
    for (const t of ['marketplace_cart_packages', 'marketplace_package_orders']) {
        await query(`
            ALTER TABLE ${t}
                ADD COLUMN IF NOT EXISTS content_by VARCHAR(10),
                ADD COLUMN IF NOT EXISTS doc_url TEXT,
                ADD COLUMN IF NOT EXISTS doc_name TEXT,
                ADD COLUMN IF NOT EXISTS brief JSONB,
                ADD COLUMN IF NOT EXISTS image_url TEXT,
                ADD COLUMN IF NOT EXISTS video_url TEXT,
                ADD COLUMN IF NOT EXISTS map_url TEXT,
                ADD COLUMN IF NOT EXISTS company JSONB`);
    }
    await query(`ALTER TABLE marketplace_package_orders ADD COLUMN IF NOT EXISTS writing_fee NUMERIC(10,2) NOT NULL DEFAULT 0`);
})().catch(err => { ready = null; throw err; }));

const rowOut = (p) => ({
    code: p.code, category: p.category, category_name: CATEGORIES[p.category]?.name || p.category, tier: p.tier, name: p.name,
    price: Number(p.price), links: p.links, delivery_days: p.delivery_days, features: p.features || [], active: p.active, sort: p.sort,
    per_link: !!CATEGORIES[p.category]?.per_link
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
