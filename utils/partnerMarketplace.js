/**
 * Partner marketplaces (AgencyOS first)
 *
 * A partner marketplace is another app that sells our sites to ITS OWN clients, using this backend:
 *  - No public signup / login: the partner's server opens a session for its client with a secret key
 *    (header X-Partner-Key = env MARKETPLACE_<KEY>_PARTNER_KEY). Without that env var the partner is switched off.
 *  - No Free / Pro plans: every client sees all approved sites and can order (no masking, no $499 first top-up,
 *    no welcome credit, never paused, wallet money doesn't expire).
 *  - Everything else (prices per marketplace, cart, checkout, wallet top-ups with the same fees, orders,
 *    the team's client_orders flow) is the normal marketplace code.
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { query, transaction } = require('../config/database');
const { cleanCountry } = require('./countries');

const PARTNER_MARKETPLACES = ['agencyos'];
const isPartner = (marketplace) => PARTNER_MARKETPLACES.includes(marketplace);
const SESSION_HOURS = 1;

const partnerKey = (marketplace) => process.env[`MARKETPLACE_${String(marketplace).toUpperCase()}_PARTNER_KEY`] || '';

/** true when the request carries this partner's secret key (compared in constant time) */
const partnerKeyOk = (req, marketplace) => {
    const want = partnerKey(marketplace);
    const got = String(req.headers['x-partner-key'] || '');
    if (!want || want.length < 24 || !got) return false;
    const a = crypto.createHash('sha256').update(got).digest();
    const b = crypto.createHash('sha256').update(want).digest();
    return crypto.timingSafeEqual(a, b);
};

/** Any partner marketplace's key (used to let the partner's server past the per-IP rate limit) */
const anyPartnerKeyOk = (req) => PARTNER_MARKETPLACES.some(m => partnerKeyOk(req, m));

/** Is this client account one of a partner marketplace? */
const isPartnerClient = async (clientId, db = { query }) => {
    const u = (await db.query(`SELECT marketplace FROM users WHERE id = $1`, [clientId])).rows[0];
    return !!(u && isPartner(u.marketplace));
};

let schemaReady = null;
const ensureSchema = () => (schemaReady = schemaReady || (async () => {
    // The partner's own client id → our client account (one account per partner client)
    await query(`
        CREATE TABLE IF NOT EXISTS marketplace_partner_accounts (
            id SERIAL PRIMARY KEY,
            marketplace VARCHAR(30) NOT NULL,
            external_id VARCHAR(100) NOT NULL,
            client_user_id INT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (marketplace, external_id)
        )`);
})().catch(err => { schemaReady = null; throw err; }));

const cleanExternalId = (v) => String(v || '').trim().slice(0, 100);
const validEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

/**
 * @route POST /api/marketplace/:marketplace/partner/session   (header X-Partner-Key)
 * Body { external_id, name, email, country_code }
 * Finds or creates the client account for the partner's client and returns a short session token.
 * The partner's server keeps the token; the client never sees the key.
 */
const openSession = async (req, res, next) => {
    try {
        const marketplace = req.params.marketplace;
        if (!isPartner(marketplace)) return res.status(404).json({ error: 'Not Found', message: 'Unknown marketplace' });
        if (!partnerKey(marketplace)) return res.status(503).json({ error: 'Not Configured', message: 'This marketplace is not switched on' });
        if (!partnerKeyOk(req, marketplace)) return res.status(401).json({ error: 'Unauthorized', message: 'Wrong partner key' });
        await ensureSchema();

        const externalId = cleanExternalId(req.body.external_id);
        if (!externalId) return res.status(400).json({ error: 'Validation Error', message: 'external_id is required' });
        const name = String(req.body.name || '').trim().slice(0, 190) || 'Client';
        const email = String(req.body.email || '').trim().toLowerCase().slice(0, 190);
        const country = req.body.country_code ? cleanCountry(req.body.country_code) : null;

        const user = await transaction(async (tx) => {
            // one partner client at a time (two first requests can't make two accounts)
            await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`partner:${marketplace}:${externalId}`]);
            const link = (await tx.query(
                `SELECT u.id, u.name, u.email, u.role, u.status, u.marketplace, u.country_code
                 FROM marketplace_partner_accounts pa JOIN users u ON u.id = pa.client_user_id
                 WHERE pa.marketplace = $1 AND pa.external_id = $2`, [marketplace, externalId]
            )).rows[0];
            if (link) {
                if (link.role !== 'client' || link.marketplace !== marketplace) throw Object.assign(new Error('Account mismatch'), { statusCode: 409 });
                // keep name / country in step with the partner (country only fills a gap or changes when given)
                await tx.query(
                    `UPDATE users SET name = $1, country_code = COALESCE($2, country_code), last_login = NOW(),
                            login_count = COALESCE(login_count, 0) + 1, updated_at = NOW() WHERE id = $3`,
                    [name, country, link.id]
                );
                return { ...link, name, country_code: country || link.country_code };
            }
            // New account. Use the client's real email (for order emails) unless it already belongs to
            // ANY other account here (blogger, Link Brain buyer, staff…) – that account is never touched.
            const taken = !validEmail(email) || (await tx.query(`SELECT 1 FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`, [email])).rows.length;
            const accountEmail = taken
                ? `${marketplace}-${externalId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 40) || crypto.randomBytes(6).toString('hex')}-${crypto.randomBytes(3).toString('hex')}@partner.invalid`
                : email;
            const password = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10); // never used: no password login
            const created = (await tx.query(
                `INSERT INTO users (name, email, password, role, status, marketplace, email_verified_at, created_at, updated_at, country_code, last_login, login_count)
                 VALUES ($1, $2, $3, 'client', 1, $4, NOW(), NOW(), NOW(), $5, NOW(), 1)
                 RETURNING id, name, email, role, status, marketplace, country_code`,
                [name, accountEmail, password, marketplace, country]
            )).rows[0];
            await tx.query(`INSERT INTO wallets (user_id, balance, created_at, updated_at) VALUES ($1, 0, NOW(), NOW())`, [created.id]);
            await tx.query(
                `INSERT INTO marketplace_partner_accounts (marketplace, external_id, client_user_id) VALUES ($1, $2, $3)`,
                [marketplace, externalId, created.id]
            );
            return created;
        });
        if (user.status !== 1) return res.status(403).json({ error: 'Account Disabled', message: 'This client account is blocked – please contact support' });

        const token = jwt.sign({ id: user.id, email: user.email, role: 'Client', marketplace }, process.env.JWT_SECRET, { expiresIn: `${SESSION_HOURS}h` });
        const w = (await query(`SELECT COALESCE(balance, 0)::float AS balance FROM wallets WHERE user_id = $1 ORDER BY id DESC LIMIT 1`, [user.id])).rows[0];
        res.json({
            token,
            expires_in: SESSION_HOURS * 3600,
            user: { id: user.id, name: user.name, country_code: user.country_code || null, wallet_balance: w ? w.balance : 0 }
        });
    } catch (error) {
        if (error.statusCode === 409) return res.status(409).json({ error: 'Conflict', message: 'This client is linked to a different account – please contact support' });
        next(error);
    }
};

module.exports = { PARTNER_MARKETPLACES, isPartner, isPartnerClient, partnerKeyOk, anyPartnerKeyOk, ensureSchema, openSession };
