/**
 * Site price change log
 *
 * Every change to a site's Guest Post / Niche Edit / FC prices is written to site_price_changes
 * (old value, new value, when, who and from where) by a database trigger, so no change is missed.
 * Code that edits sites sets new_sites.price_changed_by / price_change_source in the same UPDATE;
 * the trigger records them and clears them again (a later edit that doesn't set them logs "unknown").
 */
const { query } = require('../config/database');

const FIELDS = [
    ['gp_price', 'Guest post price'],
    ['niche_edit_price', 'Niche edit price'],
    ['fc_gp', 'FC guest post price'],
    ['fc_ne', 'FC niche edit price']
];

let ready = null;
const ensureSchema = () => (ready = ready || (async () => {
    await query(`
        CREATE TABLE IF NOT EXISTS site_price_changes (
            id SERIAL PRIMARY KEY,
            site_id INTEGER NOT NULL,
            root_domain TEXT,
            field VARCHAR(40) NOT NULL,
            old_value TEXT,
            new_value TEXT,
            changed_by INTEGER,
            source VARCHAR(40),
            changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        )`);
    await query(`CREATE INDEX IF NOT EXISTS idx_site_price_changes_site ON site_price_changes (site_id, changed_at DESC)`);
    await query(`ALTER TABLE new_sites ADD COLUMN IF NOT EXISTS price_changed_by INTEGER`);
    await query(`ALTER TABLE new_sites ADD COLUMN IF NOT EXISTS price_change_source VARCHAR(40)`);
    await query(`
        CREATE OR REPLACE FUNCTION lm_price_num(t TEXT) RETURNS NUMERIC AS $$
        DECLARE x TEXT := regexp_replace(COALESCE(t, ''), '[^0-9.]', '', 'g');
        BEGIN
            IF x ~ '^[0-9]+(\\.[0-9]+)?$' THEN RETURN x::NUMERIC; END IF;
            RETURN 0;
        END $$ LANGUAGE plpgsql IMMUTABLE`);
    const checks = FIELDS.map(([col, label]) => `
            IF lm_price_num(OLD.${col}::text) IS DISTINCT FROM lm_price_num(NEW.${col}::text) THEN
                INSERT INTO site_price_changes (site_id, root_domain, field, old_value, new_value, changed_by, source)
                VALUES (NEW.id, NEW.root_domain, '${label}', OLD.${col}::text, NEW.${col}::text, NEW.price_changed_by, NEW.price_change_source);
            END IF;`).join('');
    await query(`
        CREATE OR REPLACE FUNCTION lm_log_site_price() RETURNS trigger AS $$
        BEGIN${checks}
            NEW.price_changed_by := NULL;
            NEW.price_change_source := NULL;
            RETURN NEW;
        END $$ LANGUAGE plpgsql`);
    await query(`DROP TRIGGER IF EXISTS trg_lm_log_site_price ON new_sites`);
    await query(`
        CREATE TRIGGER trg_lm_log_site_price
        BEFORE UPDATE OF gp_price, niche_edit_price, fc_gp, fc_ne, price_changed_by ON new_sites
        FOR EACH ROW EXECUTE FUNCTION lm_log_site_price()`);
})().catch((e) => { ready = null; throw e; }));

/** Price history of one site, newest first, with who changed it */
const historyFor = async (siteId) => {
    await ensureSchema();
    const r = await query(
        `SELECT c.id, c.field, c.old_value, c.new_value, c.source, c.changed_at, u.name AS changed_by_name, u.email AS changed_by_email
           FROM site_price_changes c LEFT JOIN users u ON u.id = c.changed_by
          WHERE c.site_id = $1 ORDER BY c.changed_at DESC, c.id DESC`,
        [siteId]
    );
    return r.rows;
};

module.exports = { ensureSchema, historyFor };
