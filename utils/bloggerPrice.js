/**
 * Blogger price locked per order
 *
 * new_order_process_details.blogger_price = what we pay the blogger for this order, fixed the moment the order
 * is placed with them (row created). Changing the site's price later never changes it – only new orders get the
 * new price. If the order is moved to a different site, the price of that site is locked instead.
 *
 * A database trigger fills it on insert, so every way of creating an order is covered.
 * Existing orders are filled once: completed ones with the amount that was credited to the blogger,
 * the rest with the site's price at the time this was switched on.
 */
const { query } = require('../config/database');

// order type + FC → which site price column applies (same rule as everywhere else)
const PRICE_FROM_SITE_SQL = (o, s) => `
    CASE WHEN LOWER(COALESCE(${o}.order_type, '')) LIKE '%niche%' OR LOWER(COALESCE(${o}.order_type, '')) LIKE '%edit%' OR LOWER(COALESCE(${o}.order_type, '')) LIKE '%insertion%'
         THEN CASE WHEN ${o}.fc::text IN ('1', 'true') AND lm_price_num(${s}.fc_ne::text) > 0 THEN lm_price_num(${s}.fc_ne::text) ELSE lm_price_num(${s}.niche_edit_price::text) END
         ELSE CASE WHEN ${o}.fc::text IN ('1', 'true') AND lm_price_num(${s}.fc_gp::text) > 0 THEN lm_price_num(${s}.fc_gp::text) ELSE lm_price_num(${s}.gp_price::text) END
    END`;

let ready = null;
const ensureSchema = () => (ready = ready || (async () => {
    await query(`ALTER TABLE new_order_process_details ADD COLUMN IF NOT EXISTS blogger_price NUMERIC(12,2)`);

    // "$35", "35 USD" → 35 ; anything else → 0
    await query(`
        CREATE OR REPLACE FUNCTION lm_price_num(t TEXT) RETURNS NUMERIC AS $$
        DECLARE x TEXT := regexp_replace(COALESCE(t, ''), '[^0-9.]', '', 'g');
        BEGIN
            IF x ~ '^[0-9]+(\\.[0-9]+)?$' THEN RETURN x::NUMERIC; END IF;
            RETURN 0;
        END $$ LANGUAGE plpgsql IMMUTABLE`);

    await query(`
        CREATE OR REPLACE FUNCTION lm_fill_blogger_price() RETURNS trigger AS $$
        DECLARE v NUMERIC;
        BEGIN
            -- keep a locked price unless the order moved to another site
            IF NEW.blogger_price IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.new_site_id IS NOT DISTINCT FROM OLD.new_site_id) THEN
                RETURN NEW;
            END IF;
            SELECT ${PRICE_FROM_SITE_SQL('o', 's')} INTO v
              FROM new_sites s
              LEFT JOIN new_order_processes p ON p.id = NEW.new_order_process_id
              LEFT JOIN new_orders o ON o.id = p.new_order_id
             WHERE s.id = NEW.new_site_id;
            IF v IS NOT NULL AND v > 0 THEN NEW.blogger_price := v; END IF;
            RETURN NEW;
        END $$ LANGUAGE plpgsql`);

    await query(`DROP TRIGGER IF EXISTS trg_lm_fill_blogger_price ON new_order_process_details`);
    await query(`
        CREATE TRIGGER trg_lm_fill_blogger_price
        BEFORE INSERT OR UPDATE OF new_site_id ON new_order_process_details
        FOR EACH ROW EXECUTE FUNCTION lm_fill_blogger_price()`);

    // One-time fill for orders that don't have it yet (only touches empty ones)
    // 1. completed orders: the amount that was credited to the blogger's wallet
    const credited = await query(`
        UPDATE new_order_process_details nopd SET blogger_price = c.price
          FROM (SELECT DISTINCT ON (order_detail_id) order_detail_id, price::NUMERIC AS price
                  FROM wallet_histories
                 WHERE type = 'credit' AND order_detail_id IS NOT NULL AND price::NUMERIC > 0
                 ORDER BY order_detail_id, id) c
         WHERE c.order_detail_id = nopd.id AND nopd.blogger_price IS NULL`);
    // 2. the rest: the site's price now (locked from today)
    const fromSite = await query(`
        UPDATE new_order_process_details nopd SET blogger_price = x.v
          FROM (SELECT d.id, ${PRICE_FROM_SITE_SQL('o', 's')} AS v
                  FROM new_order_process_details d
                  JOIN new_sites s ON s.id = d.new_site_id
                  LEFT JOIN new_order_processes p ON p.id = d.new_order_process_id
                  LEFT JOIN new_orders o ON o.id = p.new_order_id
                 WHERE d.blogger_price IS NULL) x
         WHERE x.id = nopd.id AND x.v > 0`);
    if (credited.rowCount || fromSite.rowCount) {
        console.log(`Blogger prices locked: ${credited.rowCount} from wallet credits, ${fromSite.rowCount} from site prices`);
    }
})().catch((e) => { ready = null; throw e; }));

module.exports = { ensureSchema };
