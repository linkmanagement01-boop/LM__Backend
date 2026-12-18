/**
 * Content Strategy engine v3 – the "content-strategist" skill's pillar plan & calendar (same structure as the
 * skill's v3 sheet: README · Existing Content Audit · Cluster Map · Unique Keyword Topics · Content Calendar ·
 * Keyword Map · Lead Magnet Rec · Priority Pages), powered by real data instead of a manual Ahrefs export.
 *
 * Research (APIs, real data):
 *   - client's existing blog + pages from its sitemap, and the keywords each URL already ranks for (DataForSEO ranked_keywords)
 *   - competitors' keyword gap + long-tail suggestions (DataForSEO Labs) – real volume + KD
 *   - live Google checks: AI Overview (+ cited sites), People Also Ask, related searches, ads, top results; Reddit / Quora
 *   - client & competitor pages read
 * Plan (AI, skill rules) → code enforces: meta title gate (keyword in first 5 words, ≤ 60 chars), no keyword on two pages,
 *   step order within a pillar, N posts per month, real volume + MSV tier (never invented – "no tool data" when none exists),
 *   Demand Evidence Score counted from real signals, keyword map (every keyword → exactly one page).
 * Kept from v2 as extra tabs: Niche Intelligence (research), AI Visibility Plan, Methodology, website changes, roadmap, CTA.
 */

const FORUM_RE = /(^|\.)(reddit|quora|stackexchange|tripadvisor|mumsnet|team-bhp)\.|forum|community|answers\./i;
const VIDEO_RE = /(^|\.)(youtube|vimeo)\./i;
const SOCIAL_RE = /(^|\.)(instagram|facebook|pinterest|linkedin|tiktok|x|twitter)\./i;
const MARKET_RE = /(^|\.)(amazon|flipkart|meesho|myntra|nykaa|ebay|etsy|walmart|ajio|snapdeal|indiamart)\./i;
const STOP = new Set(['for', 'the', 'a', 'an', 'of', 'to', 'in', 'on', 'and', 'or', 'with', 'is', 'are', 'how', 'what', 'best', 'vs', 'your', 'my', 'do', 'does', 'can', 'i']);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
// plural → singular: patches → patch, wigs → wig, faces → face, accessories → accessory (not "fac")
const stem = (w) => (w.length <= 3 ? w : /ies$/.test(w) ? w.slice(0, -3) + 'y' : /(ss|sh|ch|x)es$/.test(w) ? w.slice(0, -2) : /[^s]s$/.test(w) ? w.slice(0, -1) : w);
// words that don't change what a post is about (used when comparing a new post with an existing one)
const GENERIC = new Set([...STOP, 'top', 'guide', 'ideas', 'idea', 'tips', 'women', 'woman', 'ladies', 'lady', 'female', 'girls', 'girl', 'why', 'which', 'when', 'should',
    'know', 'you', 'before', 'buying', 'buy', 'choose', 'choosing', 'right', 'perfect', 'ultimate', 'complete', 'new', 'look', 'looks', 'real', 'really', 'actually',
    'work', 'works', 'every', 'that', 'this', 'it', 'its', 'at', 'from', 'by', 'about', 'will', 'be', 'get', 'make', 'need', 'things', 'ways', 'everything']);
const tokens = (s) => norm(s).split(' ').filter(Boolean);
const t = (v, max = 400) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const arr = (v, max = 20, len = 200) => (Array.isArray(v) ? v : []).map(x => t(x, len)).filter(Boolean).slice(0, max);
const num = (v) => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? null : Number(v));
const hostOf = (u) => { try { return new URL(String(u).split(' ')[0]).hostname.replace(/^www\./, ''); } catch { return null; } };
const pathOf = (u) => { try { return new URL(u).pathname.replace(/\/+$/, '/') || '/'; } catch { return String(u || ''); } };
const FUNNELS = ['TOFU', 'MOFU', 'BOFU'];
const AWARENESS = ['Unaware', 'Problem-Aware', 'Solution-Aware', 'Product-Aware', 'Most-Aware'];

/** All important words of `kw` appear in `text` (plural-tolerant) */
const covers = (text, kw) => {
    const tt = new Set(tokens(text).map(stem));
    const kt = tokens(kw).filter(w => !STOP.has(w)).map(stem);
    if (!kt.length) return false;
    if (kt.every(w => tt.has(w))) return true;
    // near-exact: "preapproved" = "pre-approved" = "pre approved" (compare without spaces / hyphens)
    const compact = norm(text).replace(/\s+/g, '');
    return kt.every(w => tt.has(w) || compact.includes(w));
};

/** Skill title gate on the META title: keyword (verbatim or near-exact) within the first 5 words, 35–60 characters */
const titleQA = (title, kw) => {
    const T = norm(title), K = norm(kw);
    let inTitle = false, first5 = false;
    if (K && T.includes(K)) {
        inTitle = true;
        first5 = T.slice(0, T.indexOf(K)).split(' ').filter(Boolean).length < 5;
    } else if (covers(title, kw)) {
        inTitle = true;
        const tw = tokens(title).map(stem);
        const firstKw = tokens(kw).filter(w => !STOP.has(w)).map(stem)[0];
        first5 = tw.indexOf(firstKw) > -1 && tw.indexOf(firstKw) < 5;
    }
    const chars = String(title || '').length;
    return { kw_in_title: inTitle, first5, chars, pass: inTitle && first5 && chars <= 60 && chars >= 35 };
};

const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'vs', 'with', 'from', 'into', 'nor', 'per', 'via']);
/** Consistent Title Case: capitalise words, small words lower-case (except first word / after ":"), keep acronyms & brand caps */
const titleCase = (s) => {
    let startOfPart = true;
    return String(s || '').split(/(\s+)/).map(w => {
        if (/^\s+$/.test(w) || !w) return w;
        const core = w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
        const lower = core.toLowerCase();
        let out = w;
        if (!startOfPart && SMALL.has(lower)) out = w.replace(core, lower);
        else if (core && core === lower) out = w.replace(core, core.charAt(0).toUpperCase() + core.slice(1));
        startOfPart = /[:?!–—-]$/.test(w);
        return out;
    }).join('');
};

/** Monthly search volume → tier (the sheet's "MSV Tier"); null = no tool data */
const tierOf = (v) => (v === null || v === undefined ? 'No tool data' : v >= 10000 ? 'Very High' : v >= 2000 ? 'High' : v >= 500 ? 'Medium' : v >= 100 ? 'Low' : v > 0 ? 'Very Low' : 'Zero (tool)');

/** "2026-12" + 0..n → { label: "Dec 2026", ym } */
const monthAt = (startYm, i) => {
    const [y, m] = startYm.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    return { label: `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`, ym: `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`, date: d };
};
/** n publish dates spread over the weekdays of a month */
const publishDates = (monthDate, n) => {
    const days = [];
    const d = new Date(monthDate);
    while (d.getUTCMonth() === monthDate.getUTCMonth()) { if (![0, 6].includes(d.getUTCDay())) days.push(new Date(d)); d.setUTCDate(d.getUTCDate() + 1); }
    return Array.from({ length: n }, (_, i) => days[Math.min(days.length - 1, Math.floor(i * days.length / Math.max(n, 1)))].toISOString().slice(0, 10));
};

const SKILL_RULES = `You follow the "content-strategist" method (dual surface: Google rankings AND being cited by AI answer engines).
Non-negotiable: research-based (use ONLY the data given, never invent facts or numbers); never invent search volume; every page has a primary keyword, sub-intents, funnel stage, awareness level and an AI answer target.
H1 vs META TITLE: the H1 is the reader-facing title and may lead with the hook; the META TITLE must contain the primary keyword verbatim or near-exact within the first five words, then a short hook, 48-60 characters (never over 60). If it won't fit, the keyword wins and the hook goes.
Funnel: TOFU = Unaware + Problem-Aware (informational), MOFU = Problem-Aware + Solution-Aware (how to choose, X vs Y, best X for Y), BOFU = Product-Aware + Most-Aware (service, pricing, reviews, brand vs competitor, alternatives, local). Keep a healthy balance; never mostly TOFU.
Progression: within a pillar, Step 1 is the entry point (TOFU / problem-aware) and later steps go deeper toward the decision (BOFU). Every post links UP to its landing/service page and SIDEWAYS to the previous and next step.
Plan pages, not keywords: one page absorbs a cluster of related low-volume phrasings as secondary keywords. Two pages must never target the same dominant intent; where a keyword overlaps an existing post, refresh that post or take a clearly different angle and link to it.
Demand modes: A = demand capture (real volume), B = demand discovery (little volume, real evidence), C = demand creation (new category).
Write in English. Answer ONLY with JSON.`;

/** Client's existing posts + pages from its sitemap (free) */
const crawlClient = async (domain, getPage, setProgress, id) => {
    const pi = require('../jobs/postIndexer');
    const found = await pi.discoverSitemap(domain).catch(() => null);
    if (!found) return { posts: [], pages: [], sitemap: null };
    const urls = [];
    const take = (entries, kind) => entries.forEach(e => urls.push({ url: e.loc, lastmod: e.lastmod, kind }));
    if (found.parsed.type === 'urlset') take(found.parsed.entries, 'mixed');
    else {
        for (const child of found.parsed.entries.slice(0, 20)) {
            try {
                const parsed = pi.parseSitemap(await pi.fetchText(child.loc));
                if (parsed.type === 'urlset') take(parsed.entries, pi.isPostSitemap(child.loc) ? 'post' : /page/i.test(child.loc) ? 'page' : 'other');
            } catch { /* skip that child */ }
        }
    }
    const host = domain.replace(/^www\./, '');
    const same = urls.filter(u => hostOf(u.url) === host);
    // blog posts: /blog/, /blogs/ (Shopify), /news/, dated URLs …; product URLs are never posts
    const isProduct = (u) => /\/(products?|product-category|collections?\/[^/]+\/products?)\//i.test(u);
    const looksPost = (u) => /\/(blogs?|news|articles?|insights|guides?|resources|learn|posts?)\/[^/]+/i.test(u) || /\/\d{4}\/\d{2}\//.test(u);
    let posts = same.filter(u => !isProduct(u.url) && (looksPost(u.url) || (u.kind === 'post' && found.parsed.type !== 'urlset')));
    const pages = same.filter(u => !posts.includes(u) && !isProduct(u.url) && u.kind !== 'other' && !/\/(tag|category|author|page)\//i.test(u.url));
    posts = posts.sort((a, b) => (b.lastmod ? new Date(b.lastmod) : 0) - (a.lastmod ? new Date(a.lastmod) : 0)).slice(0, 120);
    // real titles for the posts (cached page reads)
    const out = [];
    for (let i = 0; i < posts.length; i += 6) {
        await setProgress(id, `Research: reading the client’s existing blog posts (${Math.min(i + 6, posts.length)} of ${posts.length})…`);
        const batch = await Promise.all(posts.slice(i, i + 6).map(async (u) => {
            const pg = await getPage(u.url).catch(() => ({ status: 'failed' }));
            return { url: u.url, title: t(pg.h1 || pg.title || pi.titleFromUrl(u.url), 160), lastmod: u.lastmod || null, words: pg.body_text ? String(pg.body_text).split(/\s+/).length : null };
        }));
        out.push(...batch);
    }
    return { posts: out, pages: pages.slice(0, 120).map(u => ({ url: u.url, path: pathOf(u.url), title: t(pi.titleFromUrl(u.url) || pathOf(u.url), 120) })), sitemap: found.url };
};

/**
 * Run the strategy. helpers: { d4s, ai, setProgress, getPage, cleanDomain, CapReached }.
 * settings: { posts_per_month, months, start_month: 'YYYY-MM' }
 */
const run = async ({ p, ctx, country, helpers, settings = {} }) => {
    const { d4s, ai, setProgress, getPage, CapReached } = helpers;
    const id = p.id;
    const D = p.client_domain;
    const data = p.data || {};
    const comps = (data.competitors || []).slice(0, 5);
    const brand = data.ai?.brand || D;
    const sources = [];
    const soft = (promise) => promise.catch(err => { if (err instanceof CapReached) throw err; console.error('[ContentStrategy]', err.message); return null; });
    const PPM = Math.min(20, Math.max(2, parseInt(settings.posts_per_month) || 10));
    const NM = Math.min(12, Math.max(1, parseInt(settings.months) || 6));
    const now = new Date();
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)); // calendar starts next month by default
    const startYm = /^\d{4}-\d{2}$/.test(settings.start_month || '') ? settings.start_month : `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`;
    const months = Array.from({ length: NM }, (_, i) => monthAt(startYm, i));
    const TOTAL = PPM * NM;

    // ── Keyword pool (real data only) ──
    const pool = new Map();
    const addKw = (kw, info, src) => {
        const k = norm(kw); if (!k || k.length > 90) return;
        const cur = pool.get(k) || { keyword: k, volume: null, kd: null, intent: null, cpc: null, competitors: [], sources: [] };
        if (info.volume !== null && info.volume !== undefined) cur.volume = Math.max(cur.volume ?? 0, info.volume);
        cur.kd = cur.kd ?? info.kd ?? null; cur.intent = cur.intent || info.intent || null; cur.cpc = cur.cpc ?? info.cpc ?? null;
        if (info.competitor && !cur.competitors.includes(info.competitor)) cur.competitors.push(info.competitor);
        if (!cur.sources.includes(src)) cur.sources.push(src);
        pool.set(k, cur);
    };

    // ── Research is saved for 24 h: a rebuild / retry the same day re-uses it instead of paying DataForSEO again ──
    const byFunnel = (i) => ({ informational: 'TOFU', commercial: 'MOFU', transactional: 'BOFU', navigational: 'BOFU' }[i] || 'TOFU');
    const cc = data.content_cache;
    const cached = cc && cc.domain === D && cc.country === p.country && cc.competitors === comps.map(c => c.domain).join(',') && (Date.now() - new Date(cc.at).getTime()) < 24 * 3600 * 1000 ? cc : null;
    let site, urlKws, compPages, seeds, serp, paa, related, forum;
    if (cached) {
        await setProgress(id, 'Re-using today’s research (no new API cost)…');
        site = cached.site; urlKws = new Map(cached.urlKws); compPages = cached.compPages; seeds = cached.seeds; serp = cached.serp;
        paa = new Set(cached.paa); related = new Set(cached.related); forum = cached.forum;
        cached.pool.forEach(k => pool.set(k.keyword, k));
        sources.push(...cached.sources, `Research re-used from ${String(cached.at).slice(0, 16).replace('T', ' ')} UTC (saved for 24 h – no new DataForSEO cost)`);
    } else {
    // ── R1: client's existing content (sitemap) + what each URL already ranks for ──
    await setProgress(id, 'Research: reading the client’s sitemap…');
    site = await crawlClient(D, getPage, setProgress, id).catch(() => ({ posts: [], pages: [], sitemap: null }));
    sources.push(site.sitemap ? `Client sitemap (${site.sitemap}): ${site.posts.length} blog posts, ${site.pages.length} pages` : 'Client sitemap not found – existing content audit limited to ranking pages');
    await setProgress(id, 'Research: keywords the client already ranks for, per page…');
    const rk = await soft(d4s(ctx, 'dataforseo_labs/google/ranked_keywords/live', {
        target: D, location_code: country.loc, language_code: country.lang, limit: 500, order_by: ['ranked_serp_element.serp_item.etv,desc']
    }));
    urlKws = new Map(); // url → [{keyword, volume, position}]
    for (const it of rk?.items || []) {
        const s = it.ranked_serp_element?.serp_item; const kd = it.keyword_data || {};
        if (!s?.url || !kd.keyword) continue;
        addKw(kd.keyword, { volume: num(kd.keyword_info?.search_volume), kd: num(kd.keyword_properties?.keyword_difficulty), intent: kd.search_intent_info?.main_intent, cpc: num(kd.keyword_info?.cpc) }, 'client_ranks');
        const list = urlKws.get(s.url) || [];
        list.push({ keyword: norm(kd.keyword), volume: num(kd.keyword_info?.search_volume), position: num(s.rank_group) });
        urlKws.set(s.url, list);
    }
    // ranking blog-like URLs missing from the sitemap list
    for (const u of urlKws.keys()) if (!site.posts.some(x => x.url === u) && /\/(blog|news|articles?|guides?)\//i.test(u) && site.posts.length < 140) site.posts.push({ url: u, title: t(require('../jobs/postIndexer').titleFromUrl(u), 160), lastmod: null });
    if (rk) sources.push(`DataForSEO Labs – ${rk.items?.length || 0} keywords the client already ranks for (per URL)`);

    // ── R2: competitors' keyword gap ──
    compPages = {};
    for (const c of comps) {
        await setProgress(id, `Research: keywords ${c.domain} ranks for and the client doesn't…`);
        const r = await soft(d4s(ctx, 'dataforseo_labs/google/domain_intersection/live', {
            target1: c.domain, target2: D, intersections: false, location_code: country.loc, language_code: country.lang, limit: 80,
            order_by: ['first_domain_serp_element.etv,desc'], filters: [['first_domain_serp_element.rank_group', '<=', 20]]
        }));
        const pages = new Map();
        for (const it of r?.items || []) {
            const kd = it.keyword_data || {};
            addKw(kd.keyword, { volume: num(kd.keyword_info?.search_volume), kd: num(kd.keyword_properties?.keyword_difficulty), intent: kd.search_intent_info?.main_intent, cpc: num(kd.keyword_info?.cpc), competitor: c.domain }, 'gap');
            const url = it.first_domain_serp_element?.url;
            if (url) { const pg = pages.get(url) || { url, keywords: 0, etv: 0 }; pg.keywords++; pg.etv += num(it.first_domain_serp_element.etv) || 0; pages.set(url, pg); }
        }
        compPages[c.domain] = [...pages.values()].sort((a, b) => b.etv - a.etv).slice(0, 5).map(x => ({ ...x, etv: Math.round(x.etv) }));
    }
    sources.push(`DataForSEO Labs – keyword gap for ${comps.length} competitor(s) (top-20 rankings the client lacks)`);

    // ── R3: long-tail suggestions ──
    seeds = [...new Set([...(p.keywords || []), ...(data.ai?.niche_keywords || [])].map(norm).filter(Boolean))].slice(0, 4);
    for (const s of seeds) {
        await setProgress(id, `Research: long-tail searches around “${s}”…`);
        const r = await soft(d4s(ctx, 'dataforseo_labs/google/keyword_suggestions/live', {
            keyword: s, location_code: country.loc, language_code: country.lang, limit: 80, include_seed_keyword: true, order_by: ['keyword_info.search_volume,desc']
        }));
        for (const it of r?.items || []) addKw(it.keyword, { volume: num(it.keyword_info?.search_volume), kd: num(it.keyword_properties?.keyword_difficulty), intent: it.search_intent_info?.main_intent, cpc: num(it.keyword_info?.cpc) }, 'suggestion');
    }
    if (seeds.length) sources.push(`DataForSEO Labs – keyword suggestions for: ${seeds.join(', ')}`);

    // ── R4: SERP & AI reality check + forums ──
    const ranked = [...pool.values()].filter(k => k.volume).sort((a, b) => (b.competitors.length - a.competitors.length) || (b.volume - a.volume));
    const queries = [...new Set([
        ...(p.keywords || []).map(norm),
        ...FUNNELS.flatMap(f => ranked.filter(k => byFunnel(k.intent) === f).slice(0, 2).map(k => k.keyword)),
        ...ranked.slice(0, 6).map(k => k.keyword)
    ].filter(Boolean))].slice(0, 10);
    serp = [];
    paa = new Set(); related = new Set(); forum = [];
    for (const q of queries) {
        await setProgress(id, `Research: checking Google for “${q}”…`);
        const r = await soft(d4s(ctx, 'serp/google/organic/live/advanced', { keyword: q, location_code: country.loc, language_code: country.lang, depth: 10, load_async_ai_overview: true }));
        const items = r?.items || [];
        const organic = items.filter(i => i.type === 'organic').map(i => {
            const raw = hostOf((i.breadcrumb || '').split(' ')[0]) || hostOf(i.url);
            const host = raw && !/(^|\.)google\./.test(raw) ? raw : null;
            const kind = !host ? 'other' : FORUM_RE.test(host) ? 'forum' : VIDEO_RE.test(host) ? 'video' : SOCIAL_RE.test(host) ? 'social' : MARKET_RE.test(host) ? 'marketplace'
                : host === D ? 'client' : comps.some(c => host.endsWith(c.domain)) ? 'competitor' : 'site';
            return { host, kind };
        });
        const aio = items.find(i => i.type === 'ai_overview');
        const pq = (items.find(i => i.type === 'people_also_ask')?.items || []).map(x => t(x.title, 160)).filter(Boolean);
        const rs = (items.find(i => i.type === 'related_searches')?.items || []).map(x => t(x, 120)).filter(Boolean);
        pq.forEach(x => paa.add(x)); rs.forEach(x => related.add(x));
        const real = organic.filter(o => o.host);
        serp.push({
            query: q, ai_overview: !!aio, aio_cited: [...new Set((aio?.references || []).map(x => (x.domain || '').replace(/^www\./, '')).filter(d => d && !/google\./.test(d)))].slice(0, 6),
            features: [...new Set(items.map(i => i.type).filter(x => !['organic', 'ai_overview'].includes(x)))], paa: pq.slice(0, 6), ads: items.some(i => i.type === 'paid'),
            top5: real.slice(0, 5).map(o => o.host), top5_types: real.slice(0, 5).map(o => o.kind), forums_ranking: real.slice(0, 5).some(o => o.kind === 'forum')
        });
    }
    if (serp.length) sources.push(`Google SERP checks (DataForSEO, live) for ${serp.length} queries`);
    const niche = seeds[0] || norm(data.ai?.category) || D;
    for (const s of ['reddit.com', 'quora.com']) {
        await setProgress(id, `Research: what people ask on ${s}…`);
        const r = await soft(d4s(ctx, 'serp/google/organic/live/advanced', { keyword: `site:${s} ${niche}`, location_code: country.loc, language_code: country.lang, depth: 20 }));
        for (const i of (r?.items || []).filter(x => x.type === 'organic')) forum.push({ site: s, title: t(i.title, 160) });
    }
    if (forum.length) sources.push(`Reddit / Quora threads found via Google (${forum.length})`);
    if (helpers.saveCache) {
        await helpers.saveCache({
            at: new Date().toISOString(), domain: D, country: p.country, competitors: comps.map(c => c.domain).join(','),
            site, urlKws: [...urlKws.entries()], compPages, seeds, serp, paa: [...paa], related: [...related], forum,
            pool: [...pool.values()], sources: [...sources]
        }).catch(err => console.error('[ContentStrategy] research cache not saved:', err.message));
    }
    }

    // ── R5: pages read ──
    await setProgress(id, 'Research: reading the client’s and competitors’ key pages…');
    const read = async (u) => { const pg = await getPage(u).catch(() => ({ status: 'failed' })); return { url: u, title: t(pg.title, 150), h1: t(pg.h1, 150), words: pg.body_text ? String(pg.body_text).split(/\s+/).length : null, excerpt: t(pg.body_text, 400), ok: pg.status === 'ok' }; };
    const clientPages = [];
    for (const u of [`https://${D}/`, ...(data.top_pages || []).map(x => x.url)].filter((u, i, a) => a.indexOf(u) === i).slice(0, 5)) clientPages.push(await read(u));
    const compRead = [];
    for (const c of comps) { const top = compPages[c.domain]?.[0]?.url; compRead.push({ competitor: c.domain, page: await read(top || `https://${c.domain}/`) }); }

    let poolList = [...pool.values()].sort((a, b) => (b.competitors.length - a.competitors.length) || ((b.volume || 0) - (a.volume || 0)));
    const offQuestions = new Set(); // real questions about services the client doesn't offer
    const kwLine = (k) => `${k.keyword} | vol ${k.volume ?? 'n/a'} | KD ${k.kd ?? '?'} | ${k.intent || '?'}${k.competitors.length ? ` | comp ${k.competitors.length}` : ''}${k.sources.includes('client_ranks') ? ' | client ranks' : ''}`;
    const existingLine = (x) => `${x.title} (${pathOf(x.url)})${(urlKws.get(x.url) || []).length ? ` – ranks: ${(urlKws.get(x.url) || []).slice(0, 3).map(k => `${k.keyword} #${k.position} (${k.volume ?? '?'})`).join(', ')}` : ''}`;
    const context =
        `CLIENT: ${D} – brand "${brand}" – ${data.ai?.summary || ''}\nCategory: ${data.ai?.category || '-'} · Country: ${country.name}\n` +
        `Client strength: authority ${data.client?.authority ?? '?'}, referring domains ${data.client?.referring_domains ?? '?'}, organic traffic ${data.client?.etv ?? '?'}/mo, ${data.client?.keywords ?? 0} ranking keywords\n` +
        `Client key pages:\n${clientPages.map(x => `- ${x.url} | ${x.title || '-'} | H1 ${x.h1 || '-'} | ~${x.words ?? '?'} words`).join('\n')}\n` +
        `Client site pages (service/landing candidates): ${site.pages.slice(0, 60).map(x => x.path).join(', ') || '-'}\n` +
        `Client's EXISTING BLOG (${site.posts.length}):\n${site.posts.slice(0, 120).map(existingLine).join('\n') || '-'}\n` +
        `Competitors: ${comps.map(c => `${c.domain} (authority ${c.authority ?? '?'}, traffic ${c.etv ?? '?'}/mo)`).join('; ') || '-'}\n` +
        `Competitor pages:\n${compRead.map(x => `- ${x.competitor}: ${x.page.url} | ${x.page.title || '-'}`).join('\n')}`;
    const buildResearch = () =>
        `KEYWORD POOL (real Google data – ONLY these volumes are real):\n${poolList.slice(0, 220).map(kwLine).join('\n')}\n\n` +
        `PEOPLE ALSO ASK:\n${[...paa].filter(q => !offQuestions.has(q)).slice(0, 50).join('\n') || '-'}\n\nRELATED SEARCHES:\n${[...related].filter(q => !offQuestions.has(q)).slice(0, 40).join('\n') || '-'}\n\n` +
        `REDDIT / QUORA THREADS:\n${forum.filter(f => !offQuestions.has(f.title)).slice(0, 30).map(f => `[${f.site}] ${f.title}`).join('\n') || '-'}\n\n` +
        `SERP CHECKS:\n${serp.map(s => `- "${s.query}": AI Overview ${s.ai_overview ? `YES (cites ${s.aio_cited.join(', ') || '?'})` : 'no'}; ads ${s.ads ? 'yes' : 'no'}; top5 ${s.top5.map((h, i) => `${h}(${s.top5_types[i]})`).join(', ')}`).join('\n')}`;
    let research = buildResearch();

    // services typed by the admin (optional) win over what the AI reads from the site
    const splitList = (s) => String(s || '').split(/[,;\n|]+/).map(x => t(x, 80)).filter(x => x.length > 1).slice(0, 40);
    const givenServices = splitList(settings.services), givenExclude = splitList(settings.exclude);
    const servicesLine = (givenServices.length ? `The client sells ONLY these (given by the agency – use exactly these as offers_list): ${givenServices.join(', ')}.\n` : '')
        + (givenExclude.length ? `Never plan content about: ${givenExclude.join(', ')}.\n` : '');

    // ── AI 1: dossier + pillars ──
    await setProgress(id, 'Writing the research dossier and choosing the pillars…');
    const A1 = {};
    const A1raw = await ai(ctx, `${SKILL_RULES}
Build the research dossier and the pillar structure. JSON:
{"business_snapshot":{"niche":"","offers":"","goal":"","business_type":"local|national|global","target_geo":""},
"offers_list":["each product / service the client really sells – taken from its own pages (service / collection / product pages, home page)"],
"not_offered":["products / services that competitors or the keyword data cover but the client does NOT sell"],
"query_landscape":[{"theme":"","query":"real question from the data","source":"PAA|related|forum|keyword gap|suggestion|client ranks","funnel":"TOFU|MOFU|BOFU","awareness":"Unaware|Problem-Aware|Solution-Aware|Product-Aware|Most-Aware"}],
"pain_language":[{"customer":"","industry":"","where":""}],
"buying_journey":[{"stage":"","trigger":"","search":"","need":"","objection":""}],
"serp_verdict":[{"query":"","format":"","gap":""}],
"competitor_gap":[{"competitor":"","owns":"","thin":"","missing":"","opportunity":""}],
"entity_map":{"central":"","connected":[{"entity":"","type":"","covered":"yes|partly|no","priority":"high|medium|low"}]},
"pillars":[{"name":"service/product pillar","hub":"the client's existing landing/service page path from the site pages list, or a proposed /path/ (mark proposed)","hub_exists":true,"demand_mode":"A|B|C","evidence":"","reasoning":"","share":25,"local_track":false}],
"unique_share":15}
${servicesLine}query_landscape 25-35 rows, pain_language 8-14, buying_journey 5 rows, entity_map 15-25. Pillars: 4-8, each built on one item of offers_list (the business's real services/products – never on something only competitors sell, never a generic topic); share = % of the ${TOTAL} new posts this pillar should get (shares + unique_share = 100). local_track true only if the business is local and the pillar has real local angles.`,
        `${context}\n\n${research}`, 16000).catch(err => { if (err instanceof CapReached) throw err; return null; });
    // long answer got cut off / empty → ask for just the pillars (short answer), keep whatever dossier parts came back
    if (!A1raw?.pillars?.length) {
        await setProgress(id, 'Choosing the pillars (second try)…');
        const P = await ai(ctx, `${SKILL_RULES}
Choose the content pillars for this client. JSON: {"pillars":[{"name":"service/product pillar","hub":"existing landing/service page path from the site pages list, or a proposed /path/","hub_exists":true,"demand_mode":"A|B|C","evidence":"","reasoning":"","share":25,"local_track":false}],"unique_share":15}
${servicesLine}4-8 pillars, each built on one of the business's real services/products (never something only competitors sell); shares + unique_share = 100.`,
            `${context.slice(0, 6000)}\n\nTop keywords:\n${poolList.slice(0, 80).map(kwLine).join('\n')}`, 4000);
        if (!P?.pillars?.length) throw new Error('The AI did not return the pillar structure – please try again (today’s research is saved, so a retry costs only the AI part)');
        Object.assign(A1, A1raw || {}, { pillars: P.pillars, unique_share: P.unique_share });
    } else Object.assign(A1, A1raw);
    const lvl = (a) => (AWARENESS.find(x => x.toLowerCase() === String(a || '').toLowerCase().replace(' aware', '-aware')) || AWARENESS.find(x => x.toLowerCase().startsWith(String(a || '').toLowerCase().slice(0, 5))) || 'Problem-Aware');
    const fun = (f) => (FUNNELS.includes(String(f || '').toUpperCase()) ? String(f).toUpperCase() : 'TOFU');
    const dossier = {
        business_snapshot: { niche: t(A1.business_snapshot?.niche, 200), offers: t(A1.business_snapshot?.offers, 400), goal: t(A1.business_snapshot?.goal, 100), business_type: t(A1.business_snapshot?.business_type, 60), target_geo: t(A1.business_snapshot?.target_geo, 100) || country.name },
        query_landscape: (A1.query_landscape || []).slice(0, 40).map(q => ({ theme: t(q.theme, 60), query: t(q.query, 200), source: t(q.source, 40), funnel: fun(q.funnel), awareness: lvl(q.awareness) })).filter(q => q.query),
        pain_language: (A1.pain_language || []).slice(0, 16).map(x => ({ customer: t(x.customer, 160), industry: t(x.industry, 120), where: t(x.where, 60) })).filter(x => x.customer),
        buying_journey: (A1.buying_journey || []).slice(0, 6).map(x => ({ stage: lvl(x.stage), trigger: t(x.trigger, 200), search: t(x.search, 200), need: t(x.need, 200), objection: t(x.objection, 200) })),
        serp_findings: serp.map(s => { const v = (A1.serp_verdict || []).find(x => norm(x.query) === norm(s.query)) || {}; return { ...s, format: t(v.format, 80), gap: t(v.gap, 300) }; }),
        competitor_gap: (A1.competitor_gap || []).slice(0, 6).map(x => ({ competitor: t(x.competitor, 100), owns: t(x.owns, 300), thin: t(x.thin, 300), missing: t(x.missing, 300), opportunity: t(x.opportunity, 300) })),
        entity_map: { central: t(A1.entity_map?.central, 120), connected: (A1.entity_map?.connected || []).slice(0, 30).map(e => ({ entity: t(e.entity, 80), type: t(e.type, 30), covered: ['yes', 'partly', 'no'].includes(e.covered) ? e.covered : 'no', priority: ['high', 'medium', 'low'].includes(e.priority) ? e.priority : 'medium' })).filter(e => e.entity) },
        forum_threads: forum.slice(0, 30), paa: [...paa].slice(0, 50), related: [...related].slice(0, 40)
    };
    const sitePaths = new Set(site.pages.map(x => x.path));
    let pillars = A1.pillars.slice(0, 8).map(x => {
        const hub = t(x.hub, 160) || '/';
        return { name: t(x.name, 80), hub, hub_exists: sitePaths.has(pathOf(hub.startsWith('http') ? hub : `https://${D}${hub.startsWith('/') ? '' : '/'}${hub}`)) || (!!x.hub_exists && !/propos/i.test(hub)), demand_mode: ['A', 'B', 'C'].includes(x.demand_mode) ? x.demand_mode : 'A', evidence: t(x.evidence, 300), reasoning: t(x.reasoning, 400), share: Math.max(5, Math.min(40, num(x.share) || 10)), local_track: !!x.local_track };
    });

    // ── Service fit: the plan only covers what the client really sells. Competitors' keyword gap brings in
    //    services the client doesn't offer (other product types, salon / clinic treatments, competitor brands) – those are removed ──
    const offers = givenServices.length ? givenServices : arr(A1.offers_list, 30, 80).length ? arr(A1.offers_list, 30, 80) : splitList(dossier.business_snapshot.offers);
    const notOffered = [...new Set([...givenExclude, ...arr(A1.not_offered, 30, 80)])];
    // strict = fill-up topics: only clearly on-offer topics pass (an empty slot is better than an unrelated post)
    const serviceCheck = async (rows, label, strict = false) => { // rows: strings → Map(index → why) of the rows that are OFF
        const off = new Map();
        for (let i = 0; i < rows.length; i += 150) {
            const batch = rows.slice(i, i + 150);
            await setProgress(id, `Service check: ${label} (${Math.min(i + 150, rows.length)} of ${rows.length})…`);
            const R = await soft(ai(ctx, `You check whether content topics fit a business. Answer ONLY with JSON.
The client (${brand}, ${country.name}) sells ONLY: ${offers.join(', ') || dossier.business_snapshot.offers || data.ai?.summary || '-'}.
It does NOT offer: ${notOffered.join(', ') || '(not listed – judge from the offers)'}.
A line FITS when an article about it would naturally lead the reader to one of the client's products / services: any type, variant, synonym or accessory of what they sell; the problem it solves; looks / results / occasions the products can create; how to choose / use / care for them; prices; comparisons; the client's own brand.
A line is OFF only when the reader needs something the client does NOT provide: a different product type or audience they don't serve, a service or procedure they don't do (e.g. cutting, colouring, surgery, medical treatment), a competitor's brand (any keyword containing a competitor's brand name – watch for names that look like the client's brand), or a topic with no link to the offers.
Competitors: ${comps.map(c => c.domain).join(', ') || '-'}.
${strict ? `STRICT CHECK (topics added to fill the calendar): a line FITS only when it is clearly about one of the offers above and belongs to one of these pillars: ${pillars.map(x => x.name).join(' | ')}. A topic that clearly belongs to one of these pillars FITS (including what-is / how-to / price / comparison questions about it). OFF: SEO or marketing for a specific industry, niche or audience the client does not target, software / tool lists, general marketing or business topics, and services that are not in the offers or pillars. Use the reason only for OFF lines – never list a line that fits.` : 'When in doubt, it FITS (the planned posts are checked again later).'} JSON: {"off":[{"i":0,"why":"max 8 words"}]} – list ONLY the OFF lines (empty list when all fit).`,
                batch.map((r, j) => `i=${i + j} | ${r}`).join('\n'), 3000));
            for (const o of R?.off || []) {
                const k = Number(o.i), why = t(o.why, 80);
                if (/\b(fits?|fitting|relevant|matches)\b/i.test(why) && !/\b(not|no|doesn|isn)\b/i.test(why)) continue; // the AI listed a line it says fits
                if (k >= i && k < i + batch.length) off.set(k, why || 'not a service the client offers');
            }
        }
        return off;
    };
    const removedOff = []; // { keyword, why } – shown in Methodology
    // competitor brand names in a keyword ("nish hair extensions" ≠ the client's "Hair Niche") – removed by code, no AI needed
    const compact = (s) => norm(s).replace(/\s+/g, '');
    const ownBrand = compact(D.split('.')[0]);
    const compBrands = comps.map(c => compact(String(c.domain).replace(/^www\./, '').split('.')[0])).filter(b => b.length >= 4 && b !== ownBrand && !ownBrand.includes(b));
    const compBrandOf = (kw) => { const k = compact(kw); return k.includes(ownBrand) ? null : compBrands.find(b => k.includes(b) || (b.length >= 6 && k.includes(b.replace(/(hair|wig|store|shop|india|official)$/, '')) && b.replace(/(hair|wig|store|shop|india|official)$/, '').length >= 4)) || null; };
    {
        const cand = poolList.filter(k => k.volume).slice(0, 300);
        const qs = [...new Set([...paa, ...related, ...forum.map(f => f.title)])].slice(0, 120);
        const rows = [...pillars.map(x => `PILLAR: ${x.name} – ${x.reasoning.slice(0, 120)}`), ...cand.map(k => k.keyword), ...qs];
        const off = await serviceCheck(rows, 'keywords and pillars');
        const NP = pillars.length;
        // pillars on something the client doesn't sell are dropped (at least 3 stay)
        const offPillars = pillars.map((x, j) => ({ x, why: off.get(j) })).filter(o => o.why);
        if (offPillars.length && NP - offPillars.length >= 3) {
            pillars = pillars.filter(x => !offPillars.some(o => o.x === x));
            offPillars.forEach(o => removedOff.push({ keyword: `Pillar: ${o.x.name}`, why: o.why }));
        }
        cand.forEach((k, j) => { k.checked = true; const why = off.get(NP + j); if (why) { k.off = why; removedOff.push({ keyword: k.keyword, why }); } });
        qs.forEach((q, j) => { if (off.has(NP + cand.length + j)) offQuestions.add(q); });
        for (const k of poolList) { const b = !k.off && compBrandOf(k.keyword); if (b) { k.off = `competitor brand (${b})`; removedOff.push({ keyword: k.keyword, why: k.off }); } }
        // given exclusions are removed by code as well (no AI needed)
        for (const k of poolList) if (!k.off && givenExclude.some(e => covers(k.keyword, e))) { k.off = 'excluded by the agency'; removedOff.push({ keyword: k.keyword, why: k.off }); }
        poolList = poolList.filter(k => !k.off);
        research = buildResearch();
        if (removedOff.length) sources.push(`Service check: ${removedOff.length} keyword(s) / pillar(s) removed – about services ${brand} doesn’t offer`);
    }
    const scopeRule = `SERVICE FIT: only plan topics that lead the reader to what the client sells: ${offers.join(', ') || dossier.business_snapshot.offers || '-'}.${notOffered.length ? ` Never plan topics about: ${notOffered.join(', ')}.` : ''}`;
    const existingTitles = site.posts.slice(0, 140).map(x => `- ${x.title}`).join('\n') || '-';
    const uniqueShare = Math.max(5, Math.min(25, num(A1.unique_share) || 15));
    const shareSum = pillars.reduce((a, x) => a + x.share, 0) || 1;
    const uniqueQuota = Math.max(2, Math.round(TOTAL * uniqueShare / 100));
    pillars.forEach(x => { x.quota = Math.max(2, Math.round((TOTAL - uniqueQuota) * x.share / shareSum)); });

    // ── AI 2: existing content audit ──
    const audit = [];
    for (let i = 0; i < Math.min(site.posts.length, 120); i += 30) {
        const batch = site.posts.slice(i, i + 30);
        await setProgress(id, `Existing content audit: posts ${i + 1}–${i + batch.length} of ${Math.min(site.posts.length, 120)}…`);
        const A2 = await soft(ai(ctx, `${SKILL_RULES}
Audit the client's existing blog posts. For each: map it to one pillar, flag problems (OVERLAP / CANNIBALISATION with another post, OUT OF DATE, RETARGET to a better keyword it already ranks for, THIN, KEEP), and when a refresh will win more traffic give the refresh target: a keyword from the pool or from what the post already ranks for, a new meta title (keyword first, ≤60 chars) and the keywords the refreshed post absorbs. JSON:
{"posts":[{"i":0,"pillar":"exact pillar name or 'Unique Keyword Topics'","action":"short flag + what to do (empty when nothing to do)","target_keyword":"","meta_title":"","absorbed":["keywords from the pool"]}]}`,
            `Pillars: ${pillars.map(x => x.name).join(' | ')}\n\nPosts:\n${batch.map((x, j) => `i=${i + j} | ${existingLine(x)}`).join('\n')}\n\nKeyword pool:\n${poolList.slice(0, 150).map(kwLine).join('\n')}`, 7000));
        for (const a of A2?.posts || []) {
            const x = site.posts[Number(a.i)]; if (!x) continue;
            audit.push({ i: Number(a.i), month: x.lastmod ? MONTHS[new Date(x.lastmod).getUTCMonth()].toUpperCase() + ' ' + new Date(x.lastmod).getUTCFullYear() : '', title: x.title, url: x.url, pillar: t(a.pillar, 80), status: 'Published',
                action: t(a.action, 500), target_keyword: norm(a.target_keyword).slice(0, 90), meta_title: titleCase(t(a.meta_title, 120)), absorbed: arr(a.absorbed, 8, 90).map(norm) });
        }
    }
    for (const x of site.posts.slice(0, 120)) if (!audit.some(a => a.url === x.url)) audit.push({ month: '', title: x.title, url: x.url, pillar: '', status: 'Published', action: '', target_keyword: '', meta_title: '', absorbed: [] });

    // ── AI 3: new posts per pillar (steps in reading order) ──
    const pages = [];
    const usedKw = new Set(audit.map(a => a.target_keyword).filter(Boolean));
    for (const pl of pillars) {
        await setProgress(id, `Planning the “${pl.name}” pillar (${pl.quota} new posts)…`);
        const existing = audit.filter(a => a.pillar === pl.name);
        const A3 = await soft(ai(ctx, `${SKILL_RULES}
Plan ${pl.quota + 2} NEW blog posts for the pillar "${pl.name}" (hub / landing page: ${pl.hub}) in reading order. The last 2 are reserve topics. JSON:
{"posts":[{"step":"1","h1":"reader-facing title (may lead with the hook)","meta_title":"primary keyword first, 48-60 chars","primary_keyword":"a keyword from the KEYWORD POOL exactly as written, or a real question from PEOPLE ALSO ASK / RELATED SEARCHES / REDDIT-QUORA","secondary_keywords":["3-6 related pool keywords this post absorbs"],"funnel":"TOFU|MOFU|BOFU","awareness":"Unaware|Problem-Aware|Solution-Aware|Product-Aware|Most-Aware","format":"explainer|long-form guide|listicle|checklist|comparison|Q&A explainer|data post + CTA|case study|calculator guide|local guide","hook":"Pain Point|Fear|Desire|Curiosity|Urgency|Hope|Need|Proof|Decision help","landing_page":"the page this post supports (hub or another service page path)","internal_links":["titles of existing posts or of other new posts it links to"],"progression_role":"why this step exists and where it leads","sub_intents":["5-8 questions it answers"],"entities":["named things to cover"],"priority":"P1|P2|P3","notes":"angle notes, overlaps avoided"}]}
Rules: step "1".."n" = the numbered progression (Step 1 entry point → deeper → decision)${pl.local_track ? '; up to 3 extra posts may use step "Local 1".."Local 3" for genuinely local angles (they link up to the hub but sit outside the sequence)' : ''}. Every post must be NEW: never a topic the client already published (see ALL EXISTING POSTS – not even in other words); it may link to them. Every post a DIFFERENT topic – never two posts on the same angle in other words (e.g. "X partner" and "X SEO partner").
Primary keyword: ONLY a real search from the data (KEYWORD POOL exactly as written, or a real question) – never make up a keyword phrase; if the pool runs out for this pillar, plan fewer posts.
Funnel mix across the steps: roughly a third TOFU, a third MOFU, a third BOFU. Never use these keywords as primary: ${[...usedKw].slice(0, 80).join(', ') || '-'}.
${scopeRule}
Include Product-Aware / BOFU posts about the client's own brand "${brand}" where they fit this pillar (review, vs competitor, alternatives, pricing).`,
            `${context.slice(0, 2500)}\n\nPILLAR: ${pl.name} – ${pl.reasoning}\nAlready covered in this pillar (existing posts):\n${existing.map(a => `- ${a.title}${a.target_keyword ? ` (refresh target: ${a.target_keyword})` : ''}`).join('\n') || '-'}\n\nALL EXISTING POSTS (already published – never plan these topics again):\n${existingTitles}\n\nBuying journey: ${dossier.buying_journey.map(b => `${b.stage}: ${b.search}`).join(' | ')}\n\n${research}`, 9000));
        (A3?.posts || []).forEach((x, i) => {
            const kw = norm(x.primary_keyword).slice(0, 90);
            if (!kw) return;
            pages.push({ type: 'new', pillar: pl.name, step: t(x.step, 12) || String(i + 1), order: i, h1: titleCase(t(x.h1, 160)), meta_title: titleCase(t(x.meta_title, 120)), primary_keyword: kw,
                secondary: arr(x.secondary_keywords, 8, 90).map(norm).filter(k => k && k !== kw), funnel: fun(x.funnel), awareness: lvl(x.awareness), format: t(x.format, 40), hook: t(x.hook, 30),
                landing_page: t(x.landing_page, 160) || pl.hub, internal_links: arr(x.internal_links, 5, 140), progression_role: t(x.progression_role, 300), sub_intents: arr(x.sub_intents, 10, 200), entities: arr(x.entities, 12, 80),
                priority: ['P1', 'P2', 'P3'].includes(x.priority) ? x.priority : 'P2', notes: t(x.notes, 400), reserve_hint: i >= pl.quota });
            usedKw.add(kw);
        });
    }

    console.log('[ContentStrategy] after pillar planning:', pages.length);
    // ── AI 4: unique keyword topics (low-competition keywords outside the pillars) ──
    await setProgress(id, 'Finding unique low-competition topics…');
    const unusedPool = poolList.filter(k => !usedKw.has(k.keyword) && k.volume && (k.kd ?? 30) <= 30).slice(0, 120);
    const A4 = await soft(ai(ctx, `${SKILL_RULES}
Pick ${uniqueQuota + 2} standalone topics built on low-competition keywords that don't fit neatly into a pillar (the last 2 are reserve). Never a topic from the EXISTING POSTS list.
${scopeRule} JSON:
{"topics":[{"h1":"","meta_title":"","primary_keyword":"from the list","secondary_keywords":[],"funnel":"TOFU|MOFU|BOFU","awareness":"","format":"","hook":"","landing_page":"page it supports","internal_links":[],"why_unique":"why this topic is worth it (volume / KD / angle) – use only the numbers given","sub_intents":["5-8"],"entities":[],"priority":"P1|P2|P3"}]}`,
        `Pillars: ${pillars.map(x => x.name).join(' | ')}\nClient pages: ${site.pages.slice(0, 40).map(x => x.path).join(', ')}\n\nEXISTING POSTS (already published):\n${existingTitles}\n\nLow-competition keywords not used yet:\n${unusedPool.map(kwLine).join('\n') || '-'}`, 6000));
    (A4?.topics || []).forEach((x, i) => {
        const kw = norm(x.primary_keyword).slice(0, 90);
        if (!kw || usedKw.has(kw)) return;
        pages.push({ type: 'unique', pillar: 'Unique Keyword Topics', step: String(i + 1), order: i, h1: titleCase(t(x.h1, 160)), meta_title: titleCase(t(x.meta_title, 120)), primary_keyword: kw,
            secondary: arr(x.secondary_keywords, 8, 90).map(norm).filter(k => k && k !== kw), funnel: fun(x.funnel), awareness: lvl(x.awareness), format: t(x.format, 40), hook: t(x.hook, 30),
            landing_page: t(x.landing_page, 160), internal_links: arr(x.internal_links, 5, 140), why_unique: t(x.why_unique, 400), progression_role: '', sub_intents: arr(x.sub_intents, 10, 200), entities: arr(x.entities, 12, 80),
            priority: ['P1', 'P2', 'P3'].includes(x.priority) ? x.priority : 'P2', notes: '', reserve_hint: i >= uniqueQuota });
        usedKw.add(kw);
    });
    // ── Cannibalisation (code): a keyword that is already the primary of an earlier post or an existing-post refresh
    //    → the later post is MERGED (its keyword becomes a secondary of the page that owns it); reserve topics fill the slot ──
    // "same intent": same words in any order ("hair styles" = "hairstyles"), or Google's own grouping – identical volume
    // (≥ 500) with mostly the same words ("hairstyles with a round face" / "hair styles for round face" / "haircuts with round face")
    // same meaning, different word: "link building firm" = "linkbuilding company", "haro backlinks" = "haro link"
    const syn = (s) => norm(s).replace(/\bhair (styles?|cuts?)\b/g, 'hair$1')
        .replace(/\b(firms?|compan(y|ies)|agenc(y|ies)|providers?|consultants?|experts?|specialists?|vendors?)\b/g, 'provider')
        .replace(/\bback ?links?\b/g, 'link').replace(/\blinkbuilding\b/g, 'link building').replace(/\bsearch engine optimi[sz]ation\b/g, 'seo')
        .replace(/\bservices?\b/g, ' ').replace(/\s+/g, ' ').trim();
    const sig = (k) => new Set(tokens(syn(k)).filter(w => !STOP.has(w)).map(stem));
    const csig = (s) => new Set(tokens(norm(s).replace(/\bhair (styles?|cuts?)\b/g, 'hair$1')).filter(w => !GENERIC.has(w) && !/^\d+$/.test(w)).map(stem));
    const squash = (s) => tokens(syn(s)).filter(w => !GENERIC.has(w)).map(stem).join(''); // "linkbuilding company" = "link building companies"
    // words that change what the searcher wants – a keyword + one of these is a different topic ("hair patch" ≠ "hair patch price")
    const INTENT = new Set(['price', 'cost', 'pricing', 'cheap', 'affordable', 'free', 'review', 'vs', 'versus', 'alternative', 'near', 'online', 'buy', 'tool', 'software',
        'template', 'checklist', 'example', 'course', 'job', 'salary', 'meaning', 'definition', 'diy', 'care', 'size', 'type', 'mistake', 'benefit', 'report', 'reporting',
        'audit', 'strategy', 'india', 'usa', 'uk', 'local', 'men', 'man', 'kid', 'long', 'short', 'permanent', 'temporary', 'wholesale'].map(stem));
    const jac = (a, b) => [...a].filter(w => b.has(w)).length / (new Set([...a, ...b]).size || 1);
    const sameIntent = (a, b) => {
        if (a === b) return true;
        const sa = sig(a), sb = sig(b);
        const inter = [...sa].filter(w => sb.has(w)).length, union = new Set([...sa, ...sb]).size || 1;
        if (inter === sa.size && inter === sb.size) return true;
        if (squash(a) && squash(a) === squash(b)) return true;
        // one keyword = the other + one word that doesn't change the intent ("white label partner" = "white label seo partner")
        const ga = csig(a), gb = csig(b);
        const [small, big] = ga.size <= gb.size ? [ga, gb] : [gb, ga];
        if (small.size >= 2 && big.size - small.size === 1 && [...small].every(w => big.has(w)) && !INTENT.has([...big].find(w => !small.has(w)))) return true;
        const va = pool.get(a)?.volume, vb = pool.get(b)?.volume;
        return !!(va && vb && va === vb && va >= 500 && inter / union >= 0.5);
    };
    // ── Already published (code): a new post whose topic an existing post already covers is dropped – its keyword goes
    //    into a refresh of that existing post instead (same title words, same keyword the page already ranks for, or ~same H1) ──
    const existingIdx = audit.map(a => ({ a, sig: csig(a.title), kws: (urlKws.get(a.url) || []).filter(k => (k.position ?? 99) <= 20).map(k => k.keyword) }));
    const coveredBy = (x) => {
        const ks = csig(x.primary_keyword), hs = csig(x.h1 || '');
        for (const e of existingIdx) {
            if (e.kws.some(k => sameIntent(k, x.primary_keyword))) return e.a;
            // all keyword words are in the title AND they are at least half of what the title is about
            // ("hairstyles for a round face" = "Best round face shape hairstyles"; "human hair extensions" ≠ "Care & Maintenance Tips for Human Hair Extensions")
            if (ks.size >= 2 && [...ks].every(w => e.sig.has(w)) && ks.size / (e.sig.size || 1) >= 0.5) return e.a;
            if (hs.size >= 3) { const inter = [...hs].filter(w => e.sig.has(w)).length; if (inter / (new Set([...hs, ...e.sig]).size || 1) >= 0.6) return e.a; }
        }
        return null;
    };
    const coveredList = []; // { new_title, keyword, existing } – shown in Methodology
    const absorbInto = (a, x) => {
        a.absorbed = [...new Set([...a.absorbed, x.primary_keyword, ...x.secondary.slice(0, 2)])].filter(k => k !== a.target_keyword).slice(0, 10);
        if (!a.target_keyword) { a.target_keyword = x.primary_keyword; a.meta_title = ''; a.action = t(`REFRESH – this post already covers “${x.primary_keyword}”: update it instead of writing a new post${a.action ? ` · ${a.action}` : ''}`, 500); }
        else a.action = t(`${a.action ? `${a.action} · ` : ''}Also covers “${x.primary_keyword}” (new post not needed)`, 500);
        a.absorbed = a.absorbed.filter(k => k !== a.target_keyword);
        if (!coveredList.some(c => c.keyword === x.primary_keyword)) coveredList.push({ new_title: x.h1, keyword: x.primary_keyword, existing: a.title });
    };
    {
        const keep = [];
        for (const x of pages) {
            if (/\b([a-z][a-z ]{2,40}?)\s+vs\.?\s+\1\b/i.test(x.h1)) continue; // "Hair Wig vs Hair Wig" – broken AI title
            const a = coveredBy(x); if (a) absorbInto(a, x); else keep.push(x);
        }
        pages.length = 0; pages.push(...keep);
    }
    console.log('[ContentStrategy] after already-published check:', pages.length);
    // ── Real demand only (code): every primary keyword must be a real search – in the keyword data, a real question
    //    (PAA / related / forum), or given volume by DataForSEO. A made-up phrase is replaced by a real secondary keyword, or the post is dropped ──
    const realQs = [...new Set([...paa, ...related, ...forum.map(f => f.title)].map(norm))];
    const CUT_END = /\b(a|an|the|or|and|of|for|to|with|just|in|on|is|are|vs|[b-z])$/;
    const isRealQ = (kw) => !CUT_END.test(kw) && (realQs.includes(kw) || (tokens(kw).length >= 3 && realQs.some(q => q.includes(kw))));
    // the client's own brand searches (review / pricing / alternatives) are real BOFU topics even with no tool volume
    const isBrandKw = (kw) => compact(kw).includes(ownBrand);
    const isReal = (kw) => kw.length <= 55 && (isBrandKw(kw) || (pool.get(kw)?.volume > 0) || isRealQ(kw));
    const inventedDropped = []; // { title, keyword, replaced_by } – shown in Methodology
    {
        const unknown = [...new Set(pages.flatMap(x => (isReal(x.primary_keyword) ? [] : [x.primary_keyword, ...x.secondary])).filter(k => k && !pool.has(k)))];
        if (unknown.length) {
            await setProgress(id, `Checking real search volume for ${unknown.length} keyword ideas…`);
            const r = await soft(d4s(ctx, 'dataforseo_labs/google/keyword_overview/live', { keywords: unknown.slice(0, 700), location_code: country.loc, language_code: country.lang }));
            for (const it of r?.items || []) addKw(it.keyword, { volume: num(it.keyword_info?.search_volume) ?? 0, kd: num(it.keyword_properties?.keyword_difficulty), intent: it.search_intent_info?.main_intent, cpc: num(it.keyword_info?.cpc) }, 'overview');
        }
        const primaries = new Set(pages.map(x => x.primary_keyword));
        const keep = [];
        for (const x of pages) {
            if (isReal(x.primary_keyword)) { keep.push(x); continue; }
            const alt = x.secondary.find(k => isReal(k) && !primaries.has(k));
            if (alt) {
                inventedDropped.push({ title: x.h1, keyword: x.primary_keyword, replaced_by: alt });
                primaries.add(alt);
                x.secondary = x.secondary.filter(k => k !== alt);
                x.notes = t(`${x.notes ? `${x.notes} · ` : ''}Keyword “${x.primary_keyword}” has no real searches – targets “${alt}” instead`, 400);
                x.primary_keyword = alt;
                keep.push(x);
            } else inventedDropped.push({ title: x.h1, keyword: x.primary_keyword, replaced_by: null });
        }
        pages.length = 0; pages.push(...keep);
    }
    console.log('[ContentStrategy] after real-search check:', pages.length);
    // ── Service fit, second pass on the planned posts themselves (the AI may still drift to a competitor-only service) ──
    {
        const off = await serviceCheck(pages.map(x => `${x.h1} | keyword: ${x.primary_keyword}`), 'planned posts');
        // "unique topics" are picked from leftover keywords (outside the pillars) – they get the strict check, like fill-up topics
        const uniq = pages.map((x, j) => ({ x, j })).filter(o => o.x.type === 'unique' && !off.has(o.j));
        if (uniq.length) {
            const offU = await serviceCheck(uniq.map(o => `${o.x.h1} | keyword: ${o.x.primary_keyword}`), 'unique topics', true);
            uniq.forEach((o, k) => { if (offU.has(k)) off.set(o.j, `${offU.get(k)} (strict check)`); });
        }
        pages.forEach((x, j) => { const b = compBrandOf(x.primary_keyword); if (b && !off.has(j)) off.set(j, `competitor brand (${b})`); });
        pages.forEach((x, j) => { if (off.has(j)) removedOff.push({ keyword: x.primary_keyword, why: off.get(j), title: x.h1 }); });
        const keep = pages.filter((x, j) => !off.has(j));
        pages.length = 0; pages.push(...keep);
    }

    console.log('[ContentStrategy] after service check:', pages.length);
    const owner = new Map();
    const exactSame = (a, b) => { if (a === b) return true; const sa = sig(a), sb = sig(b); return (sa.size === sb.size && [...sa].every(w => sb.has(w))) || (!!squash(a) && squash(a) === squash(b)); };
    const ownerOf = (k) => owner.get(k) || [...owner.entries()].find(([ok, o]) => (o.refresh ? exactSame(ok, k) : sameIntent(ok, k)))?.[1];
    audit.filter(a => a.target_keyword).forEach(a => owner.set(a.target_keyword, { refresh: a }));
    const h1Twin = (x, list) => { const hs = csig(x.h1 || ''); return hs.size >= 3 ? list.find(y => y !== x && jac(hs, csig(y.h1 || '')) >= 0.6) : null; };
    const kept = [];
    for (const x of pages) {
        const twin = h1Twin(x, kept);
        const o = ownerOf(x.primary_keyword) || (twin ? { page: twin } : null);
        if (!o) { owner.set(x.primary_keyword, { page: x }); kept.push(x); continue; }
        if (o.page) { if (!o.page.secondary.includes(x.primary_keyword)) o.page.secondary.push(...x.secondary.filter(k => !o.page.secondary.includes(k) && k !== o.page.primary_keyword).slice(0, 3)); o.page.notes = t(`${o.page.notes ? o.page.notes + ' · ' : ''}Absorbs the merged angle “${x.h1}”`, 400); }
        else o.refresh.absorbed = [...new Set([...o.refresh.absorbed, ...x.secondary.slice(0, 3)])];
    }
    let merged = pages.length - kept.length;
    pages.length = 0; pages.push(...kept);

    // ── Duplicate review (AI): word rules can't see synonyms (company / firm / agency, cheap / affordable, SEO / search engine
    //    optimization) – the AI groups posts that ONE article would answer; each group is merged into its highest-volume post ──
    const mergedList = []; // { kept, merged } – shown in Methodology
    const aiDedupe = async (label) => {
        if (pages.length < 2) return 0;
        await setProgress(id, `Duplicate check: ${label}…`);
        const R = await soft(ai(ctx, `You review a blog content plan for repeated topics. Answer ONLY with JSON.
Two posts are the SAME topic when one article would fully answer both readers: the same question or angle in other words, synonyms (company / agency / firm / provider / service, cheap / affordable, SEO / search engine optimization, backlink / link), or different wordings of the same guide, package or comparison.
Posts are NOT the same when they answer a different question, product, audience or decision stage (e.g. "what is X" vs "X price" vs "best X" vs "X vs Y" are different).
Also list FAMILIES: 3 or more posts that are the SAME KIND of post about the same thing, differing only by a modifier – type of site / business / audience, time period, price level, size (e.g. "monthly SEO packages", "website SEO packages", "ecommerce SEO package", "affordable SEO packages", "SEO service packages" = one family). A reader would see them as the same post repeated.
NOT a family: posts that answer DIFFERENT questions about one subject (e.g. "what is X", "is X safe", "X price", "how to buy X", "X vs Y" are all separate posts).
JSON: {"groups":[[3,17,25]],"families":[[4,9,12,30]]} – groups: posts that are the same topic (2 or more); families: 3 or more posts on one subject. Leave unique posts out.`,
            pages.map((x, i) => `${i} | ${x.h1} | keyword: ${x.primary_keyword} | ${x.funnel}`).join('\n'), 3000));
        const drop = new Set();
        let n = 0;
        for (const g of R?.groups || []) {
            const idx = [...new Set((Array.isArray(g) ? g : []).map(Number))].filter(i => pages[i] && !drop.has(i));
            if (idx.length < 2) continue;
            idx.sort((a, b) => ((pool.get(pages[b].primary_keyword)?.volume || 0) - (pool.get(pages[a].primary_keyword)?.volume || 0)) || a - b);
            const keep = pages[idx[0]];
            for (const i of idx.slice(1)) {
                const x = pages[i];
                keep.secondary = [...new Set([...keep.secondary, x.primary_keyword, ...x.secondary.slice(0, 2)])].filter(k => k !== keep.primary_keyword).slice(0, 10);
                keep.notes = t(`${keep.notes ? `${keep.notes} · ` : ''}Absorbs the merged angle “${x.h1}”`, 400);
                owner.set(x.primary_keyword, { page: keep });
                mergedList.push({ kept: keep.h1, merged: x.h1, keyword: x.primary_keyword, why: 'same topic' });
                drop.add(i); n++;
            }
        }
        // families: the 2 strongest posts stay (by search volume), the others become sections of the strongest one
        for (const g of R?.families || []) {
            const idx = [...new Set((Array.isArray(g) ? g : []).map(Number))].filter(i => pages[i] && !drop.has(i));
            if (idx.length < 3) continue;
            idx.sort((a, b) => ((pool.get(pages[b].primary_keyword)?.volume || 0) - (pool.get(pages[a].primary_keyword)?.volume || 0)) || a - b);
            const keep = pages[idx[0]];
            for (const i of idx.slice(2)) {
                const x = pages[i];
                keep.secondary = [...new Set([...keep.secondary, x.primary_keyword, ...x.secondary.slice(0, 1)])].filter(k => k !== keep.primary_keyword).slice(0, 12);
                keep.notes = t(`${keep.notes ? `${keep.notes} · ` : ''}Covers “${x.primary_keyword}” as a section (similar subject)`, 400);
                owner.set(x.primary_keyword, { page: keep });
                mergedList.push({ kept: keep.h1, merged: x.h1, keyword: x.primary_keyword, why: 'similar subject' });
                drop.add(i); n++;
            }
        }
        if (n) { const rest = pages.filter((x, i) => !drop.has(i)); pages.length = 0; pages.push(...rest); merged += n; }
        return n;
    };
    console.log('[ContentStrategy] after code merge:', pages.length);
    await aiDedupe('planned posts');
    console.log('[ContentStrategy] after AI duplicate check:', pages.length);

    // ── Top-up: merges leave the calendar short → plan the missing posts on keywords nobody uses yet ──
    const wanted = TOTAL + Math.max(4, Math.round(TOTAL * 0.15)); // calendar + a few reserve topics
    // at most 15 posts per AI answer (a longer answer gets cut off and returns nothing); stop after 2 rounds that add nothing
    let roundNo = 0;
    const fillUp = async (maxRounds) => {
    for (let attempt = 1, idle = 0; attempt <= maxRounds && idle < 2 && pages.length < wanted; attempt++) {
        roundNo++;
        const before = pages.length;
        const need = Math.min(15, wanted - pages.length);
        await setProgress(id, `Planning ${need} more posts on searches nobody covers yet (round ${roundNo})…`);
        const taken = new Set([...owner.keys()]);
        let free = poolList.filter(k => k.volume && !k.off && !ownerOf(k.keyword)).slice(0, 120); // offer only searches nobody covers yet (no rewordings)
        const unchecked = free.filter(k => !k.strict_checked);
        if (unchecked.length) {
            const offK = await serviceCheck(unchecked.map(k => k.keyword), 'unused keywords', true);
            unchecked.forEach((k, j) => { k.strict_checked = true; const why = offK.get(j); if (why) { k.off = why; removedOff.push({ keyword: k.keyword, why: `${why} (fill-up check)` }); } });
            free = free.filter(k => !k.off);
        }
        // real questions with little / no tool volume are valid topics too (the skill's demand-discovery track)
        const questions = [...paa, ...related, ...forum.map(f => f.title)].filter(q => !offQuestions.has(q) && !ownerOf(norm(q))).slice(0, 80);
        const fc = Object.fromEntries(FUNNELS.map(f => [f, pages.filter(y => y.funnel === f).length]));
        const shortF = FUNNELS.filter(f => fc[f] < pages.length * 0.25);
        const funnelLine = `Funnel so far: TOFU ${fc.TOFU} · MOFU ${fc.MOFU} · BOFU ${fc.BOFU}.${shortF.length ? ` Make most of the new posts ${shortF.join(' / ')} – the plan is short there.` : ' Keep it balanced.'}`;
        const TU = await soft(ai(ctx, `${SKILL_RULES}
Plan ${need} more NEW blog posts that fill real gaps in the existing pillars – each about a search NOT covered yet (a different question, not a rewording of a used keyword).
Primary keyword: ONLY one from the UNUSED keywords list (exactly as written) or a REAL QUESTION exactly as written (low-volume demand – it will show "no tool data", that is fine). Never make up a keyword phrase.
Spread them over the pillars. ${funnelLine} Never a topic the client already published (EXISTING POSTS).
${scopeRule} JSON:
{"posts":[{"pillar":"exact pillar name","h1":"","meta_title":"keyword first, 48-60 chars","primary_keyword":"","secondary_keywords":[],"funnel":"TOFU|MOFU|BOFU","awareness":"","format":"","hook":"","landing_page":"","internal_links":[],"progression_role":"","sub_intents":["5-8"],"entities":[],"priority":"P1|P2|P3"}]}`,
            `Pillars: ${pillars.map(x => `${x.name} (hub ${x.hub})`).join(' | ')}\nUSED keywords (never use, nor rewordings of them): ${[...taken].slice(0, 250).join(', ')}\n\nUNUSED keywords (real volume):\n${free.map(kwLine).join('\n') || '-'}\n\nREAL QUESTIONS (People Also Ask, related searches, Reddit / Quora):\n${questions.join('\n') || '-'}\n\nEXISTING POSTS (already published):\n${existingTitles}`, 7000));
        // candidates: not a rewording of a search we cover, not already published, and about a service the client sells
        console.log('[ContentStrategy] fill-up round', roundNo, '– AI gave', (TU?.posts || []).length, '| free keywords', free.length);
        // the title must be about its keyword: at least half of the keyword's words appear in the H1
        // ("How Agencies Measure PR Distribution" + keyword "what is a google trends score" is rejected)
        const matchesTitle = (kw, h1) => { const kws = tokens(kw).filter(w => !GENERIC.has(w)).map(stem); const hs = new Set(tokens(h1).map(stem)); return !kws.length || kws.filter(w => hs.has(w) || norm(h1).replace(/\s+/g, '').includes(w)).length / kws.length >= 0.5; };
        const cands = (TU?.posts || []).filter(x => { const kw = norm(x.primary_keyword).slice(0, 90); return kw && isReal(kw) && matchesTitle(kw, x.h1) && !compBrandOf(kw) && !ownerOf(kw) && !h1Twin({ h1: x.h1 }, pages) && !coveredBy({ primary_keyword: kw, h1: x.h1 }); });
        const offTU = cands.length ? await serviceCheck(cands.map(x => `${t(x.h1, 160)} | keyword: ${norm(x.primary_keyword)}`), 'extra posts', true) : new Map();
        cands.forEach((x, j) => { if (offTU.has(j)) removedOff.push({ keyword: norm(x.primary_keyword), why: `${offTU.get(j)} (fill-up check)`, title: t(x.h1, 160) }); });
        cands.filter((x, j) => !offTU.has(j)).forEach(x => {
            const kw = norm(x.primary_keyword).slice(0, 90);
            if (ownerOf(kw)) return; // two candidates of the same search in this round
            const pn = norm(x.pillar);
            const pl = pillars.find(y => norm(y.name) === pn) || pillars.find(y => pn && (norm(y.name).includes(pn) || pn.includes(norm(y.name))))
                || pillars.map(y => ({ y, score: tokens(y.name).filter(w => !STOP.has(w) && covers(`${x.h1} ${kw}`, w)).length })).sort((a, b) => b.score - a.score)[0].y;
            const q = pages.filter(y => y.pillar === pl.name).length;
            const pg = { type: 'new', pillar: pl.name, step: String(q + 1), order: q, h1: titleCase(t(x.h1, 160)), meta_title: titleCase(t(x.meta_title, 120)), primary_keyword: kw,
                secondary: arr(x.secondary_keywords, 8, 90).map(norm).filter(k => k && k !== kw), funnel: fun(x.funnel), awareness: lvl(x.awareness), format: t(x.format, 40), hook: t(x.hook, 30),
                landing_page: t(x.landing_page, 160) || pl.hub, internal_links: arr(x.internal_links, 5, 140), progression_role: t(x.progression_role, 300), sub_intents: arr(x.sub_intents, 10, 200), entities: arr(x.entities, 12, 80),
                priority: ['P1', 'P2', 'P3'].includes(x.priority) ? x.priority : 'P2', notes: 'Added to fill the calendar (a planned post was a duplicate, already published or off-service)', reserve_hint: false };
            owner.set(kw, { page: pg });
            pages.push(pg);
        });
        console.log('[ContentStrategy] fill-up round', roundNo, '– candidates', cands.length, '| off-service', offTU.size, '| added', pages.length - before);
        if (pages.length > before) await aiDedupe(`round ${roundNo}`);
        idle = pages.length > before ? 0 : idle + 1;
    }
    };
    await fillUp(6);
    // still short → more real keywords around each pillar's strongest keyword (DataForSEO suggestions, ≈ $0.02 each), then fill again
    if (pages.length < TOTAL) {
        // the 2 strongest keywords of every pillar (by search volume) as seeds – up to 12 seeds
        const seedsMore = [...new Set(pillars.flatMap(pl => pages.filter(x => x.pillar === pl.name && pool.get(x.primary_keyword)?.volume > 0)
            .sort((a, b) => (pool.get(b.primary_keyword)?.volume || 0) - (pool.get(a.primary_keyword)?.volume || 0)).slice(0, 2).map(x => x.primary_keyword)))]
            .filter(k => k && !seeds.includes(k)).slice(0, 12);
        let added = 0;
        for (const sd of seedsMore) {
            await setProgress(id, `Calendar is short – researching more keywords around “${sd}”…`);
            const r = await soft(d4s(ctx, 'dataforseo_labs/google/keyword_suggestions/live', { keyword: sd, location_code: country.loc, language_code: country.lang, limit: 100, include_seed_keyword: false, order_by: ['keyword_info.search_volume,desc'] }));
            for (const it of r?.items || []) {
                const k = norm(it.keyword);
                if (!k || pool.has(k)) continue;
                addKw(it.keyword, { volume: num(it.keyword_info?.search_volume), kd: num(it.keyword_properties?.keyword_difficulty), intent: it.search_intent_info?.main_intent, cpc: num(it.keyword_info?.cpc) }, 'suggestion');
                const nk = pool.get(k); if (nk && compBrandOf(k)) nk.off = 'competitor brand';
                added++;
            }
        }
        if (added) {
            poolList = [...pool.values()].filter(k => !k.off).sort((a, b) => (b.competitors.length - a.competitors.length) || ((b.volume || 0) - (a.volume || 0)));
            sources.push(`DataForSEO Labs – ${added} more keyword suggestions around the pillars (calendar was short): ${seedsMore.join(', ')}`);
            await fillUp(8);
        }
    }
    if (pages.length < TOTAL) sources.push(`Only ${pages.length} distinct topics found for ${TOTAL} calendar slots – the calendar is shorter rather than repeating a search`);

    // ── Pillar check (AI): fill-up posts are sometimes filed under the wrong pillar ("Do backlinks still matter?" under
    //    AI visibility) – every pillar post is checked once and moved to the pillar it really belongs to (steps renumbered) ──
    {
        const pillarPosts = pages.filter(x => x.type === 'new');
        if (pillarPosts.length && pillars.length > 1) {
            await setProgress(id, 'Checking each post sits in the right pillar…');
            const R = await soft(ai(ctx, `You sort blog posts into content pillars. Answer ONLY with JSON.
Pillars: ${pillars.map((p, i) => `${i} = ${p.name}`).join(' | ')}
For each post decide which pillar it belongs to (the subject the post is mainly about). List ONLY the posts that are in the WRONG pillar now.
JSON: {"moves":[{"n":0,"pillar":2}]}`,
                pillarPosts.map((x, n) => `n=${n} | now: ${x.pillar} | ${x.h1} | keyword: ${x.primary_keyword}`).join('\n'), 3000));
            let moved = 0;
            for (const m of R?.moves || []) {
                const x = pillarPosts[Number(m.n)], to = pillars[Number(m.pillar)];
                if (!x || !to || to.name === x.pillar) continue;
                x.notes = t(`${x.notes ? `${x.notes} · ` : ''}Moved from “${x.pillar}”`, 400);
                x.pillar = to.name; x.landing_page = to.hub; moved++;
            }
            if (moved) {
                // renumber the steps of every pillar: original steps first (reading order), moved / added posts after them
                for (const pl of pillars) {
                    const list = pages.filter(x => x.pillar === pl.name && x.type === 'new' && !/^local/i.test(x.step));
                    list.sort((a, b) => ((parseInt(a.step) || 99) - (parseInt(b.step) || 99)) || (a.order - b.order));
                    list.forEach((x, i) => { x.step = String(i + 1); x.order = i; });
                }
                sources.push(`Pillar check: ${moved} post(s) moved to the pillar they belong to`);
            }
            console.log('[ContentStrategy] pillar check – moved', moved);
        }
    }
    // the AI sometimes writes "Reserve:" into the title of reserve topics – the status says that already
    const RESERVE_PREFIX = /^\s*\(?reserve(\s+topic)?\)?\s*[:\-–—]?\s*/i;
    pages.forEach(x => { x.h1 = x.h1.replace(RESERVE_PREFIX, ''); x.meta_title = x.meta_title.replace(RESERVE_PREFIX, ''); });
    if (pages.length < 5) throw new Error('The AI did not return enough posts – please try again');
    pages.forEach((x, i) => { x.n = i + 1; });

    // ── Meta title gate (code): only the META title is rewritten – the keyword (and so the post's topic) never changes ──
    for (let round = 1; round <= 3; round++) {
        const bad = pages.filter(x => !titleQA(x.meta_title, x.primary_keyword).pass);
        if (!bad.length) break;
        await setProgress(id, `Title check: rewriting ${bad.length} meta title${bad.length > 1 ? 's' : ''} (round ${round})…`);
        const fix = await soft(ai(ctx, `${SKILL_RULES}
Rewrite each META title so it passes: Title Case; the given primary keyword (verbatim, or near-exact with the same words) within the first 5 words; then ": " and a short hook that matches the H1's angle; 48-60 characters – count them, never over 60, never under 40. Do NOT change the keyword or the topic.
Return ONLY the posts listed. JSON: {"titles":[{"n":1,"meta_title":""}]}`,
            bad.map(x => `n=${x.n} | keyword: ${x.primary_keyword} | H1: ${x.h1} | current meta (${x.meta_title.length} chars): ${x.meta_title}`).join('\n'), 4000));
        const allowed = new Set(bad.map(x => x.n));
        for (const f of fix?.titles || []) {
            const x = pages.find(y => y.n === Number(f.n));
            if (x && allowed.has(x.n) && f.meta_title) x.meta_title = titleCase(t(f.meta_title, 120));
        }
    }
    // last resort (code): a meta title the AI still got wrong is built from the keyword + the H1's hook, so every row passes
    const ACRO = { seo: 'SEO', pbn: 'PBN', pbns: 'PBNs', haro: 'HARO', da: 'DA', dr: 'DR', ai: 'AI', geo: 'GEO', aeo: 'AEO', uk: 'UK', usa: 'USA', saas: 'SaaS', b2b: 'B2B', ppc: 'PPC' };
    const buildMeta = (kw, h1) => {
        // each keyword word spelled as in the H1 (SEO, PBN, RankJacker), else a known acronym, else Title Case
        const h1Words = String(h1 || '').split(/\s+/).map(w => w.replace(/[^A-Za-z0-9'-]/g, ''));
        const head = titleCase(kw.split(' ').map(w => h1Words.find(h => h.toLowerCase() === w) || ACRO[w] || (w === compact(brand) ? brand : w)).join(' '));
        // the H1's hook is added only if it fits whole (≤ 60) – never cut mid-phrase
        const hook = String(h1 || '').split(/[:?–—]\s*/).map(s => s.trim()).filter(s => s && !covers(s, kw)).join(' ');
        let title = hook && `${head}: ${hook}`.length <= 60 ? `${head}: ${hook}` : head;
        // too short → the first ending that brings it to 35–60 characters
        if (title.length < 35) {
            const pads = [`: ${brand} Guide`, `: A Complete ${brand} Guide`, `: What You Need to Know in ${new Date().getFullYear()}`, ': The Complete Guide for Beginners'];
            const fit = pads.map(p => title + p).find(x => x.length >= 35 && x.length <= 60);
            if (fit) title = fit;
        }
        return title;
    };
    for (const x of pages) if (!titleQA(x.meta_title, x.primary_keyword).pass && x.primary_keyword.length <= 55) {
        const m = buildMeta(x.primary_keyword, x.h1);
        if (titleQA(m, x.primary_keyword).pass) x.meta_title = m;
    }
    // refresh meta titles in the audit get the same gate (rewrite once)
    const badRefresh = audit.filter(a => a.target_keyword && !titleQA(a.meta_title, a.target_keyword).pass);
    if (badRefresh.length) {
        const fix = await soft(ai(ctx, `${SKILL_RULES}
Fix each META title: Title Case; the keyword within the first 5 words; ": " + short hook; 48-60 characters. JSON: {"titles":[{"k":0,"meta_title":""}]}`, badRefresh.map((a, k) => `k=${k} | keyword: ${a.target_keyword} | post: ${a.title} | meta: ${a.meta_title}`).join('\n'), 3000));
        for (const f of fix?.titles || []) { const a = badRefresh[Number(f.k)]; if (a && f.meta_title) a.meta_title = titleCase(t(f.meta_title, 120)); }
    }

    // ── Real volume for every keyword we use (DataForSEO keyword overview) ──
    const allKw = new Set([...pages.flatMap(x => [x.primary_keyword, ...x.secondary]), ...audit.flatMap(a => [a.target_keyword, ...a.absorbed])].filter(Boolean));
    const missing = [...allKw].filter(k => !pool.has(k));
    if (missing.length) {
        await setProgress(id, `Getting real search volume for ${missing.length} more keywords…`);
        const r = await soft(d4s(ctx, 'dataforseo_labs/google/keyword_overview/live', { keywords: missing.slice(0, 700), location_code: country.loc, language_code: country.lang }));
        for (const it of r?.items || []) addKw(it.keyword, { volume: num(it.keyword_info?.search_volume) ?? 0, kd: num(it.keyword_properties?.keyword_difficulty), intent: it.search_intent_info?.main_intent, cpc: num(it.keyword_info?.cpc) }, 'overview');
        sources.push(`DataForSEO Labs – keyword overview for ${missing.length} planned keyword(s)`);
    }
    const volOf = (k) => pool.get(k)?.volume ?? null;
    const kdOf = (k) => pool.get(k)?.kd ?? null;

    // ── Evidence score + volumes (code) ──
    const relatedAll = [...related, ...poolList.filter(k => k.sources.includes('suggestion')).map(k => k.keyword)];
    for (const x of pages) {
        const k = pool.get(x.primary_keyword);
        const check = serp.find(s => norm(s.query) === x.primary_keyword) || serp.find(s => covers(s.query, x.primary_keyword));
        const signals = {
            tool_volume: !!(k?.volume > 0), gsc_impressions: false,
            people_also_ask: [...paa].some(q => covers(q, x.primary_keyword)),
            autocomplete_related: relatedAll.some(q => covers(q, x.primary_keyword)),
            forum_threads: forum.some(f => covers(f.title, x.primary_keyword)) || !!check?.forums_ranking,
            paid_ads: !!check?.ads || (k?.cpc > 0),
            competitor_page: !!(k?.competitors?.length) || !!check?.top5_types?.includes('competitor'),
            ai_answers: !!check?.ai_overview, sales_support: false
        };
        Object.assign(x, {
            volume: volOf(x.primary_keyword), kd: kdOf(x.primary_keyword), tier: tierOf(volOf(x.primary_keyword)),
            secondary_vol: x.secondary.map(s => ({ keyword: s, volume: volOf(s) })),
            des: Object.values(signals).filter(Boolean).length, des_signals: signals,
            qa: titleQA(x.meta_title, x.primary_keyword), currently_cited: check?.aio_cited || [], serp_checked: !!check
        });
    }
    audit.forEach(a => { a.volume = a.target_keyword ? volOf(a.target_keyword) : null; a.absorbed_vol = a.absorbed.map(k => ({ keyword: k, volume: volOf(k) })); a.qa = a.target_keyword ? titleQA(a.meta_title, a.target_keyword) : null; });

    // ── Schedule (code): N posts / month, step order kept per pillar, P1 first; the rest is Reserve ──
    const prRank = { P1: 0, P2: 1, P3: 2 };
    const stepNum = (s) => (/^local/i.test(s) ? 50 + (parseInt(s.replace(/\D/g, '')) || 1) : parseInt(s) || 99);
    const queues = new Map();
    for (const x of pages) { const q = queues.get(x.pillar) || []; q.push(x); queues.set(x.pillar, q); }
    for (const q of queues.values()) q.sort((a, b) => stepNum(a.step) - stepNum(b.step));
    // every pillar moves forward steadily: pick the pillar that is furthest behind its share, then the higher priority
    const order = [];
    const capacity = TOTAL;
    const planned = new Map([...queues.keys()].map(k => [k, 0]));
    const share = new Map([...queues.entries()].map(([k, q]) => [k, Math.max(1, q.filter(x => !x.reserve_hint).length)]));
    let useReserve = false; // merged duplicates leave gaps → reserve topics fill them
    while (order.length < capacity) {
        let heads = [...queues.values()].map(q => q.find(x => !x.scheduled && (useReserve || !x.reserve_hint))).filter(Boolean);
        if (!heads.length && !useReserve) { useReserve = true; heads = [...queues.values()].map(q => q.find(x => !x.scheduled)).filter(Boolean); }
        if (!heads.length) break;
        const progress = (x) => planned.get(x.pillar) / share.get(x.pillar);
        heads.sort((a, b) => (progress(a) - progress(b)) || prRank[a.priority] - prRank[b.priority] || (b.des - a.des) || (b.volume || 0) - (a.volume || 0));
        heads[0].scheduled = true;
        planned.set(heads[0].pillar, planned.get(heads[0].pillar) + 1);
        order.push(heads[0]);
    }
    order.forEach((x, i) => {
        const m = months[Math.floor(i / PPM)];
        x.month = m.label; x.month_index = Math.floor(i / PPM); x.status = 'Planned';
    });
    months.forEach((m, mi) => {
        const list = order.filter(x => x.month_index === mi);
        publishDates(m.date, list.length).forEach((d, j) => { list[j].publish_date = d; });
    });
    pages.filter(x => !x.scheduled).forEach(x => { x.month = 'Reserve'; x.status = 'Reserve'; x.publish_date = null; });
    // refreshes: first two months, alongside the new posts
    const refresh = audit.filter(a => a.target_keyword);
    // ~5 refreshes per month alongside the new posts, highest-volume targets first
    refresh.sort((a, b) => (b.volume || 0) - (a.volume || 0));
    const perMonth = Math.max(5, Math.ceil(refresh.length / months.length));
    refresh.forEach((a, i) => { a.refresh_month = months[Math.min(months.length - 1, Math.floor(i / perMonth))].label; });

    // ── Keyword map (code): every keyword → exactly one page ──
    const kwMap = [];
    const seenKw = new Set();
    const pushKw = (keyword, role, page, meta, type, cluster, month) => {
        if (!keyword || seenKw.has(keyword)) return; seenKw.add(keyword);
        kwMap.push({ keyword, volume: volOf(keyword), kd: kdOf(keyword), role, page, meta_title: meta, page_type: type, cluster, month });
    };
    for (const pl of pillars) pushKw(norm(pl.hub_keyword || ''), 'Primary', pl.hub, '', 'Pillar / service page', pl.name, 'Live');
    for (const a of refresh) { pushKw(a.target_keyword, 'Primary', a.title, a.meta_title, 'Existing post – refresh', a.pillar, a.refresh_month); a.absorbed.forEach(k => pushKw(k, 'Secondary', a.title, a.meta_title, 'Existing post – refresh', a.pillar, a.refresh_month)); }
    for (const x of pages) { const type = x.status === 'Reserve' ? 'Reserve' : x.type === 'unique' ? 'New post (unique topic)' : 'New post'; pushKw(x.primary_keyword, 'Primary', x.h1, x.meta_title, type, x.pillar, x.month); x.secondary.forEach(k => pushKw(k, 'Secondary', x.h1, x.meta_title, type, x.pillar, x.month)); }
    kwMap.sort((a, b) => (b.volume || 0) - (a.volume || 0));

    // ── AI 5: priority pages (pages the plan links to that don't exist yet) ──
    await setProgress(id, 'Priority pages the plan needs…');
    const linked = new Map();
    for (const x of [...order]) {
        const lp = x.landing_page || '';
        for (const part of lp.split(/\s*\+\s*|,\s*/).map(s => s.trim()).filter(s => s.startsWith('/') || s.startsWith('http'))) {
            const path = part.startsWith('http') ? pathOf(part) : part.replace(/\s*\(.*$/, '');
            if (!linked.has(path)) linked.set(path, { path, first: x.month_index, users: [] });
            linked.get(path).users.push(x.h1);
            linked.get(path).first = Math.min(linked.get(path).first, x.month_index);
        }
    }
    const missingPages = [...linked.values()].filter(l => !sitePaths.has(l.path) && !sitePaths.has(l.path.replace(/\/$/, '')) && l.path !== '/');
    const A5 = await soft(ai(ctx, `${SKILL_RULES}
List the pages this plan needs that don't exist yet on the client's site: the missing pages given (linked from planned posts), plus any essential page a strong plan needs (author / E-E-A-T page, series hub${dossier.business_snapshot.business_type === 'local' ? ', local district / area pages for the main service' : ''}, calculators or tools mentioned). JSON:
{"pages":[{"path":"/path/","page":"name","type":"Service page|Service hub|Series hub|Calculator|E-E-A-T|District page|Hub|Housekeeping","target_keyword":"","meta_title":"keyword first, ≤60 chars","why":"dependency / reason","needed_by_month":0}]}
needed_by_month = 0-based month index of the first post that needs it (given), or your recommendation for extra pages.`,
        `Months: ${months.map((m, i) => `${i}=${m.label}`).join(', ')}\nMissing pages linked from posts:\n${missingPages.map(l => `${l.path} – first needed by month ${l.first} – used by: ${l.users.slice(0, 3).join('; ')}`).join('\n') || '-'}\nExisting pages: ${site.pages.slice(0, 60).map(x => x.path).join(', ')}\nBusiness: ${dossier.business_snapshot.offers} · ${dossier.business_snapshot.business_type} · ${dossier.business_snapshot.target_geo}`, 4000));
    const priorityPages = (A5?.pages || []).slice(0, 25).map(x => {
        const mi = Math.max(0, Math.min(NM - 1, parseInt(x.needed_by_month) || 0));
        const meta = titleCase(t(x.meta_title, 120));
        return { needed_by: mi === 0 ? `Before ${months[0].label.split(' ')[0]}` : months[mi - 1].label, page: t(x.page, 120), url: t(x.path, 160), type: t(x.type, 40), target_keyword: norm(x.target_keyword).slice(0, 90),
            volume: volOf(norm(x.target_keyword)), meta_title: meta, chars: meta.length, why: t(x.why, 400), status: sitePaths.has(t(x.path, 160)) ? 'Live – fix' : 'New' };
    });

    // ── AI 6: AI visibility plan for the scheduled posts (batches) ──
    for (let i = 0; i < order.length; i += 12) {
        const batch = order.slice(i, i + 12);
        await setProgress(id, `AI visibility plan: posts ${i + 1}–${i + batch.length} of ${order.length}…`);
        const V = await soft(ai(ctx, `${SKILL_RULES}
For each post write its AI visibility plan. JSON: {"posts":[{"n":1,"answer_target":"the question this post should be the cited answer for","variants":["2-3 chatbot phrasings"],"answer_block":"40-75 word direct, self-contained answer","citable_asset":"table / pricing / statistic with source / process / definition / first-hand test","h2s":["4-6 literal user questions"],"schema":["Article|FAQPage|HowTo|Product|LocalBusiness|Organization|Review"],"offsite":["Reddit / YouTube / review site / listicle / PR"]}]}
Never invent statistics: write [client data: …] where the client must supply a number.`,
            batch.map(x => `n=${x.n} | ${x.h1} | keyword: ${x.primary_keyword} | ${x.funnel}/${x.awareness} | sub-intents: ${x.sub_intents.slice(0, 5).join('; ')}${x.currently_cited.length ? ` | AI Overview cites: ${x.currently_cited.join(', ')}` : ''}`).join('\n') + `\n\nBusiness: ${brand} – ${data.ai?.summary || ''}`, 9000));
        for (const v of V?.posts || []) {
            const x = pages.find(y => y.n === Number(v.n)); if (!x) continue;
            const block = t(v.answer_block, 900);
            x.ai = { answer_target: t(v.answer_target, 200), variants: arr(v.variants, 3, 200), answer_block: block, answer_words: block.split(/\s+/).filter(Boolean).length, citable_asset: t(v.citable_asset, 300), h2s: arr(v.h2s, 7, 160), schema: arr(v.schema, 5, 30), offsite: arr(v.offsite, 6, 160) };
        }
    }

    // ── AI 7: lead magnets + summary + extras ──
    await setProgress(id, 'Lead magnets, website changes and roadmap…');
    const ex = (await soft(ai(ctx, `${SKILL_RULES}
JSON: {"summary":"3-4 sentences","positioning":"2 sentences",
"lead_magnets":{"primary":{"type":"","title":"","stage":"","funnel_role":"Lead capture, email list entry","placement":"exact post titles / pages","contents":["numbered outline"],"why":"niche-specific reason"},
"secondary":[{"type":"","title":"","funnel_role":"MOFU nurture / list warm-up","attaches_to":"exact post titles","contents":["..."]}]},
"site_changes":[{"area":"","issue":"","fix":"","priority":"high|medium|low"}],
"competitor_insights":[{"competitor":"","insight":""}],
"roadmap":[{"period":"${months[0].label}","focus":"","tasks":["..."]}],
"cta":{"headline":"","text":"2 sentences inviting the client to book a call"}}
3 secondary MOFU touchpoints; 5-8 site_changes; roadmap one entry per month of the calendar (${months.map(m => m.label).join(', ')}).`,
        `${context.slice(0, 3000)}\n\nCalendar:\n${months.map((m, mi) => `${m.label}: ${order.filter(x => x.month_index === mi).map(x => x.h1).join(' | ')}`).join('\n')}\nRefreshes: ${refresh.map(a => `${a.title} → ${a.target_keyword}`).join(' | ') || '-'}\nPriority pages: ${priorityPages.map(x => x.page).join(', ')}`, 7000))) || {};

    // ── Stats + README + methodology (code) ──
    const sched = order;
    const cnt = (f, list = sched) => list.filter(f).length;
    const stats = {
        scheduled: sched.length, reserve: pages.length - sched.length, refreshes: refresh.length, audit_posts: audit.length, pillars: pillars.length,
        unique_topics: cnt(x => x.type === 'unique', pages), funnel: Object.fromEntries(FUNNELS.map(f => [f, cnt(x => x.funnel === f)])),
        qa_fail: cnt(x => !x.qa.pass, pages), meta_over_60: cnt(x => x.qa.chars > 60, pages), keywords_mapped: kwMap.length, merged_duplicates: merged, already_published: coveredList.length, off_service_removed: removedOff.length, no_real_search: inventedDropped.length,
        keyword_volume_total: kwMap.reduce((a, k) => a + (k.volume || 0), 0), priority_pages: priorityPages.length,
        posts_per_month: PPM, months: months.map(m => m.label), demand_modes: Object.fromEntries(['A', 'B', 'C'].map(m => [m, pillars.filter(x => x.demand_mode === m).length]))
    };
    const range = `${months[0].label} – ${months[months.length - 1].label}`;
    const readme = [
        ['Existing Content Audit', `${audit.length} existing blog posts (from the client’s sitemap) mapped to a pillar, with overlap / cannibalisation / out-of-date / retarget flags. ${refresh.length} of them get a refresh: new meta title + a section for the keywords they absorb, about ${perMonth} a month alongside the new posts (highest-volume first).`],
        ['Cluster Map', `${pillars.length} service pillars. Each pillar lists its landing / service page, then ONLY the NEW posts in reading order (Step 1 → n) with primary + secondary keywords and the page each post supports.${pillars.some(x => x.local_track) ? ' “Local 1/2/3” steps are a parallel local track: they link up to the hub but sit outside the numbered sequence.' : ''}`],
        ['Unique Keyword Topics', `${cnt(x => x.type === 'unique', pages)} standalone topics built on low-competition keywords that don’t fit neatly into a pillar.`],
        ['Content Calendar', `${sched.length} posts – ${PPM} per month, ${range}. ${stats.reserve} reserve topics at the bottom. H1 and Meta Title are separate columns, with character count and Title QA (PASS / FAIL) on every row.`],
        ['Lead Magnet Rec', 'One BOFU lead magnet + 3 MOFU content upgrades tied to specific posts.'],
        ['How progression works', 'Step 1 posts are entry points (TOFU / problem-aware). Later steps go deeper toward the decision (BOFU). Every post links UP to its landing / service page and SIDEWAYS to the previous and next step. The calendar never publishes a step before the one it depends on.'],
        ['Volume / KD', 'Real Google monthly search volume and Keyword Difficulty from DataForSEO for this country. “No tool data” = no volume found (never estimated). MSV tier: Very High ≥10,000 · High 2,000+ · Medium 500+ · Low 100+ · Very Low 1–99.'],
        ['Service fit', `Every topic leads to what ${brand} sells: ${offers.join(', ') || dossier.business_snapshot.offers}.${notOffered.length ? ` Not offered, so not planned: ${notOffered.join(', ')}.` : ''} ${removedOff.length} keyword${removedOff.length === 1 ? '' : 's'} / topic${removedOff.length === 1 ? '' : 's'} from the competitor research ${removedOff.length === 1 ? 'was' : 'were'} removed because ${removedOff.length === 1 ? 'it is' : 'they are'} about services the client doesn’t offer (list in Methodology).`],
        ['Not duplicated', `Topics the client already published are not repeated: every new post is checked by code against the existing posts’ titles and the keywords those pages already rank for. ${coveredList.length} planned post${coveredList.length === 1 ? ' was' : 's were'} already covered – ${coveredList.length === 1 ? 'its' : 'their'} keyword went into a refresh of the existing post instead. Every new post is also a different topic from the other new posts: no keyword is the primary of two pages, near-same keywords (“white label partner” / “white label SEO partner”, “link building” / “linkbuilding”) count as one, and near-same titles are merged – ${merged} planned post${merged === 1 ? ' was' : 's were'} merged into the page that already owned the topic. Every primary keyword is a real search (keyword data or a real question)${inventedDropped.length ? ` – ${inventedDropped.length} AI keyword idea${inventedDropped.length === 1 ? '' : 's'} with no real searches ${inventedDropped.length === 1 ? 'was' : 'were'} replaced or dropped` : ''}.`],
        ['Priority Pages', 'Pages the blog plan links to that don’t exist yet, dated before the first post that needs each one.'],
        ['Keyword Map', `All ${kwMap.length} keywords in the plan (${stats.keyword_volume_total.toLocaleString('en-US')} searches/mo with volume), each assigned to exactly one page: new post, existing-post refresh, pillar page or reserve.`],
        ['H1 vs Meta Title', 'The H1 is the reader-facing title and can lead with the hook. The META TITLE contains the primary keyword verbatim or near-exact within the first five words, at 60 characters or fewer – checked by code on every row.'],
        ['Extra tabs', 'AI Visibility Plan (answer target, 40–75-word extractable answer, citable asset, H2s, schema, off-site), Niche Intelligence (the research behind the plan) and Methodology (what is verified vs assumed).']
    ];
    const methodology = {
        data_sources: sources.map(s => `${s} – ${new Date().toISOString().slice(0, 10)}`),
        demand_modes: pillars.map(x => ({ cluster: x.name, mode: x.demand_mode, why: x.reasoning || x.evidence })),
        verified: [`Volume + KD for every keyword in the plan – DataForSEO (${country.name})`, `${serp.length} live Google results checked (AI Overview + cited sites, PAA, related, ads, top 5)`, `${site.posts.length} existing posts read from the client’s sitemap + what each URL ranks for`, 'Demand Evidence Score counted by code', 'Every meta title checked by code (keyword in first 5 words, ≤ 60 chars); no keyword is primary on two pages', 'Every new post checked against the existing posts (titles + ranking keywords) and against the services the client offers'],
        assumed: ['Pain language / buying journey inferred from PAA, related-search and forum wording', 'No Google Search Console or sales/support data – those evidence signals are 0', 'Service-page paths for proposed pages are suggestions', 'Lead magnets, website changes and roadmap are recommendations'],
        priority_logic: 'P1 = quick wins and high-converting BOFU / decision posts; P2 = standard pillar steps + MOFU; P3 = long-tail builders. The calendar fills each month with the highest-priority post whose previous step is already scheduled.',
        measurement: ['Rankings + impressions per page (GSC)', 'Leads / calls / orders per page', 'AI visibility: 20–50 fixed prompts checked monthly in ChatGPT, Perplexity, Gemini and AI Overviews', 'Referral traffic from AI assistants; branded search growth'],
        review_triggers: ['6 months: prune or merge pages with no rankings, impressions, conversions or AI citations', 'Quarterly: re-check AI Overview / citation data', 'Before publishing: cannibalisation check'],
        service_fit: { offers, not_offered: notOffered, given_by_agency: givenServices.length > 0, removed: removedOff.slice(0, 200), already_published: coveredList.slice(0, 100), no_real_search: inventedDropped.slice(0, 100), merged_same_topic: mergedList.slice(0, 100) },
        limitations: ['No Google Search Console data', 'No sales call / support data', 'Existing posts beyond 120 not audited']
    };
    const lm = ex.lead_magnets || {};
    return {
        version: 3, generated_at: new Date().toISOString(), settings: { posts_per_month: PPM, months: NM, start_month: startYm, range, services: settings.services || '', exclude: settings.exclude || '' },
        summary: t(ex.summary, 1200), positioning: t(ex.positioning, 600), readme,
        dossier, pillars, audit, pages, priority_pages: priorityPages, keyword_map: kwMap, stats, methodology,
        lead_magnets: {
            primary: lm.primary ? { type: t(lm.primary.type, 60), title: t(lm.primary.title, 160), stage: t(lm.primary.stage, 40), funnel_role: t(lm.primary.funnel_role, 80), placement: t(lm.primary.placement, 400), contents: arr(lm.primary.contents, 12, 250), why: t(lm.primary.why, 500) } : null,
            secondary: (lm.secondary || []).slice(0, 3).map(s => ({ type: t(s.type, 80), title: t(s.title, 160), funnel_role: t(s.funnel_role, 80), attaches_to: t(s.attaches_to, 300), contents: arr(s.contents, 8, 250) }))
        },
        site_changes: (ex.site_changes || []).slice(0, 10).map(s => ({ area: t(s.area, 60), issue: t(s.issue, 400), fix: t(s.fix, 500), priority: ['high', 'medium', 'low'].includes(s.priority) ? s.priority : 'medium' })).filter(s => s.fix),
        competitor_insights: (ex.competitor_insights || []).slice(0, 6).map(s => ({ competitor: t(s.competitor, 100), insight: t(s.insight, 400) })).filter(s => s.insight),
        roadmap: (ex.roadmap || []).slice(0, 12).map(r => ({ period: t(r.period, 40), focus: t(r.focus, 200), tasks: arr(r.tasks, 8, 200) })),
        cta: { headline: t(ex.cta?.headline, 120) || 'Want to know why this strategy works?', text: t(ex.cta?.text, 400) || 'Book a call with our team – we’ll walk you through the plan and which changes to make first.' },
        competitor_pages: compPages, client_pages: clientPages.map(({ excerpt, ...rest }) => rest)
    };
};

module.exports = { run, titleQA, covers, norm, tierOf, titleCase, crawlClient };
