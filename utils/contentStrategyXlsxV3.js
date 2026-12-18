/**
 * Content strategy v3 → XLSX laid out like the content-strategist skill's v3 sheet:
 * README · Existing Content Audit · Cluster Map · Unique Keyword Topics · Content Calendar · Keyword Map ·
 * Lead Magnet Rec · Priority Pages  + extra tabs: AI Visibility Plan · Niche Intelligence · Methodology
 * Style: Arial, dark-blue header rows (#1F3864, white bold), month header rows in the calendar, funnel row colours,
 * frozen headers, failed title QA in red, live summary formulas.
 */
const ExcelJS = require('exceljs');

const C = { header: 'FF1F3864', section: 'FF2E4057', TOFU: 'FFE2EFDA', MOFU: 'FFFFF2CC', BOFU: 'FFFCE4D6', pillar: 'FFD6E4F0', refresh: 'FFEDEDED', fail: 'FFFFC7CE', failText: 'FF9C0006', reserve: 'FFF2F2F2' };
const FONT = { name: 'Arial', size: 10 };
const HEAD_FONT = { name: 'Arial', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const yn = (b) => (b ? 'Y' : 'N');
const join = (a, sep = '; ') => (Array.isArray(a) ? a.filter(Boolean).join(sep) : a || '');
const vol = (v) => (v === null || v === undefined ? 'No tool data' : v);
const kwv = (list) => join((list || []).map(k => `${k.keyword} (${k.volume === null || k.volume === undefined ? 'no data' : k.volume})`));

const headerRow = (ws, row, headers) => {
    const r = ws.getRow(row);
    headers.forEach((h, i) => { const c = r.getCell(i + 1); c.value = h; c.font = HEAD_FONT; c.fill = fill(C.header); c.alignment = { vertical: 'middle', wrapText: true }; });
    r.height = 30;
};
const bandRow = (ws, row, text, span) => {
    const r = ws.getRow(row);
    for (let i = 1; i <= span; i++) { const c = r.getCell(i); c.value = text; c.font = HEAD_FONT; c.fill = fill(C.header); }
    ws.mergeCells(row, 1, row, span);
};
const dataRow = (ws, row, values, color) => {
    const r = ws.getRow(row);
    values.forEach((v, i) => {
        const c = r.getCell(i + 1);
        c.value = v === null || v === undefined ? '' : v;
        c.font = FONT; c.alignment = { vertical: 'top', wrapText: true };
        if (color) c.fill = fill(color);
    });
    return r;
};
const widths = (ws, list) => list.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
const labels = (ws, row, pairs) => {
    for (const [k, v] of pairs) {
        const a = ws.getCell(row, 1), b = ws.getCell(row, 2);
        a.value = k; a.font = { ...FONT, bold: true }; a.alignment = { vertical: 'top', wrapText: true };
        b.value = v || ''; b.font = FONT; b.alignment = { vertical: 'top', wrapText: true };
        row++;
    }
    return row + 1;
};
const sectionBar = (ws, row, text, span = 2) => { bandRow(ws, row, text, span); return row + 1; };

const buildV3 = async (project, c) => {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Client Analyzer';
    const st = c.stats || {};
    const pages = c.pages || [];
    const sched = pages.filter(x => x.status === 'Planned').sort((a, b) => (a.publish_date || '').localeCompare(b.publish_date || ''));
    const reserve = pages.filter(x => x.status !== 'Planned');

    // ── README ──
    const w0 = wb.addWorksheet('README');
    const title = w0.getCell(1, 1);
    title.value = `${project.client_name || project.name} – Pillar Content Plan & Calendar (${c.settings?.range || ''})`;
    title.font = { name: 'Arial', size: 14, bold: true, color: { argb: 'FF1F3864' } };
    const sub = w0.getCell(2, 1);
    sub.value = `Built for ${project.client_domain} from real data: the client’s sitemap + what each page ranks for, competitor keyword gaps, long-tail volumes and live Google checks (DataForSEO). ${c.summary || ''}`;
    sub.font = FONT; sub.alignment = { wrapText: true };
    w0.mergeCells(2, 1, 2, 2);
    labels(w0, 4, c.readme || []);
    widths(w0, [26, 120]);

    // ── Existing Content Audit ──
    const w1 = wb.addWorksheet('Existing Content Audit');
    const h1 = ['Month', 'Title', 'Pillar', 'Live URL', 'Status', 'Action / Flag', 'Target Keyword (refresh)', 'Vol', 'Recommended Meta Title (≤60)', 'Keywords Absorbed (vol)', 'Refresh Month'];
    headerRow(w1, 1, h1);
    (c.audit || []).forEach((a, i) => {
        const r = dataRow(w1, i + 2, [a.month, a.title, a.pillar, a.url, a.status, a.action, a.target_keyword, a.target_keyword ? vol(a.volume) : '', a.meta_title, kwv(a.absorbed_vol), a.refresh_month || ''], a.target_keyword ? C.refresh : null);
        if (a.qa && !a.qa.pass) r.getCell(9).font = { ...FONT, color: { argb: C.failText } };
    });
    w1.views = [{ state: 'frozen', ySplit: 1 }];
    widths(w1, [10, 50, 24, 40, 11, 50, 30, 9, 44, 44, 12]);

    // ── Cluster Map ──
    const w2 = wb.addWorksheet('Cluster Map');
    const h2 = ['Pillar', 'Step', 'H1 (Blog Title)', 'Meta Title (≤60, primary keyword)', 'Primary Keyword', 'Vol', 'KD', 'Secondary Keywords (vol)', 'Funnel', 'Awareness', 'Format', 'Emotional Hook', 'Landing / Service Page', 'Internal Links (existing posts)', 'Progression Role', 'Priority', 'Scheduled'];
    headerRow(w2, 1, h2);
    let r2 = 2;
    const stepNum = (s) => (/^local/i.test(s) ? 50 + (parseInt(String(s).replace(/\D/g, '')) || 1) : parseInt(s) || 99);
    for (const pl of c.pillars || []) {
        const covered = (c.audit || []).filter(a => a.pillar === pl.name);
        // only NEW posts below the pillar row – existing posts + refreshes are in the Existing Content Audit tab
        const note = covered.length ? `Client already has ${covered.length} post(s) in this pillar (${covered.filter(a => a.target_keyword).length} to refresh) – not repeated here, see Existing Content Audit` : '';
        dataRow(w2, r2++, [pl.name, 'PILLAR', `Pillar page: ${pl.hub}${pl.hub_exists ? '' : ' (proposed)'}`, '', '', '', '', note, 'BOFU', 'Solution-Aware', 'Service page', '—', pl.hub, '—', 'Hub – every NEW post below links up to this page.', '—', pl.hub_exists ? 'Live' : 'New'], C.pillar)
            .eachCell(cell => { cell.font = { ...FONT, bold: true }; });
        for (const x of pages.filter(y => y.pillar === pl.name).sort((a, b) => stepNum(a.step) - stepNum(b.step))) {
            const row = dataRow(w2, r2++, [pl.name, x.step, x.h1, x.meta_title, x.primary_keyword, vol(x.volume), x.kd ?? '–', kwv(x.secondary_vol), x.funnel, x.awareness, x.format, x.hook, x.landing_page, join(x.internal_links), x.progression_role, x.priority, x.month], C[x.funnel]);
            if (!x.qa?.pass) row.getCell(4).font = { ...FONT, color: { argb: C.failText }, bold: true };
        }
    }
    w2.views = [{ state: 'frozen', ySplit: 1 }];
    widths(w2, [24, 9, 46, 44, 32, 9, 6, 44, 8, 15, 18, 14, 30, 36, 40, 8, 11]);

    // ── Unique Keyword Topics ──
    const w3 = wb.addWorksheet('Unique Keyword Topics');
    headerRow(w3, 1, ['#', 'H1 (Blog Title)', 'Meta Title (≤60, primary keyword)', 'Primary Keyword', 'Vol', 'KD', 'Secondary Keywords (vol)', 'Funnel', 'Awareness', 'Format', 'Emotional Hook', 'Landing / Service Page Supported', 'Internal Links', 'Why It’s Unique', 'Priority', 'Scheduled']);
    pages.filter(x => x.type === 'unique').forEach((x, i) => dataRow(w3, i + 2, [i + 1, x.h1, x.meta_title, x.primary_keyword, vol(x.volume), x.kd ?? '–', kwv(x.secondary_vol), x.funnel, x.awareness, x.format, x.hook, x.landing_page, join(x.internal_links), x.why_unique, x.priority, x.month], C[x.funnel]));
    w3.views = [{ state: 'frozen', ySplit: 1 }];
    widths(w3, [5, 46, 44, 32, 9, 6, 44, 8, 15, 18, 14, 30, 32, 44, 8, 11]);

    // ── Content Calendar ──
    const w4 = wb.addWorksheet('Content Calendar');
    const h4 = ['#', 'Month', 'Publish Date', 'H1 (Content Title)', 'Meta Title (≤60, primary keyword)', 'Meta Chars', 'KW in Meta (Y/N)', 'KW in First 5 Words (Y/N)', 'Title QA', 'Target Keyword', 'Vol', 'MSV Tier', 'Secondary Keywords (vol)', 'Funnel Stage', 'Awareness Level', 'Content Format', 'Emotional Hook', 'Priority', 'Cluster', 'Landing / Service Page', 'Notes', 'Status'];
    headerRow(w4, 1, h4);
    let r4 = 2, n = 0;
    const firstData = 3;
    const writePost = (x, color) => {
        n++;
        const row = dataRow(w4, r4, [n, x.month, x.publish_date ? new Date(x.publish_date + 'T00:00:00Z') : '', x.h1, x.meta_title, null, yn(x.qa?.kw_in_title), yn(x.qa?.first5), x.qa?.pass ? 'PASS' : 'FAIL', x.primary_keyword, vol(x.volume), x.tier, kwv(x.secondary_vol), x.funnel, x.awareness, x.format, x.hook, x.priority, x.pillar, x.landing_page, [x.progression_role, x.why_unique, x.notes].filter(Boolean).join(' '), x.status], color);
        row.getCell(6).value = { formula: `LEN(E${r4})`, result: (x.meta_title || '').length };
        if (x.publish_date) row.getCell(3).numFmt = 'dd mmm yyyy';
        if (!x.qa?.pass) row.getCell(9).font = { ...FONT, bold: true, color: { argb: C.failText } }, row.getCell(9).fill = fill(C.fail);
        r4++;
    };
    for (const label of (c.stats?.months || [])) {
        const list = sched.filter(x => x.month === label);
        if (!list.length) continue;
        bandRow(w4, r4++, `${label} – ${list.length} posts`, h4.length);
        list.forEach(x => writePost(x, C[x.funnel]));
    }
    const lastData = r4 - 1;
    if (reserve.length) {
        bandRow(w4, r4++, `Reserve – ${reserve.length} topics`, h4.length);
        reserve.forEach(x => writePost(x, C.reserve));
    }
    r4++;
    bandRow(w4, r4++, 'SUMMARY (live formulas – re-checks if you edit a meta title)', 4);
    const sum = [['Scheduled posts', st.scheduled], ['Reserve topics', st.reserve], ['TOFU / MOFU / BOFU (scheduled)', `${st.funnel?.TOFU || 0} / ${st.funnel?.MOFU || 0} / ${st.funnel?.BOFU || 0}`],
        ['Title QA failures (target 0)', { formula: `COUNTIF(I${firstData}:I${r4 - 3},"FAIL")`, result: st.qa_fail || 0 }], ['Meta titles over 60 chars (target 0)', { formula: `COUNTIF(F${firstData}:F${r4 - 3},">60")`, result: st.meta_over_60 || 0 }],
        ['Existing-post refreshes', st.refreshes], ['Keywords mapped', `${st.keywords_mapped} (${(st.keyword_volume_total || 0).toLocaleString('en-US')} searches/mo)`]];
    for (const [k, v] of sum) { const a = w4.getCell(r4, 1), b = w4.getCell(r4, 2); a.value = k; a.font = { ...FONT, bold: true }; b.value = v; b.font = FONT; r4++; }
    w4.views = [{ state: 'frozen', xSplit: 4, ySplit: 1 }];
    widths(w4, [5, 10, 12, 48, 46, 7, 8, 9, 8, 32, 9, 10, 44, 9, 15, 18, 13, 8, 26, 30, 44, 10]);
    void lastData;

    // ── Keyword Map ──
    const w5 = wb.addWorksheet('Keyword Map');
    headerRow(w5, 1, ['#', 'Keyword', 'Volume', 'KD', 'Role', 'Assigned Page (H1 / URL)', 'Meta Title', 'Page Type', 'Pillar / Cluster', 'Month']);
    (c.keyword_map || []).forEach((k, i) => dataRow(w5, i + 2, [i + 1, k.keyword, vol(k.volume), k.kd ?? '', k.role, k.page, k.meta_title, k.page_type, k.cluster, k.month]));
    w5.views = [{ state: 'frozen', ySplit: 1 }];
    widths(w5, [5, 40, 11, 6, 10, 50, 46, 22, 26, 11]);

    // ── Lead Magnet Rec ──
    const w6 = wb.addWorksheet('Lead Magnet Rec');
    const lm = c.lead_magnets || {};
    let r6 = sectionBar(w6, 1, 'PRIMARY BOFU LEAD MAGNET');
    if (lm.primary) r6 = labels(w6, r6, [['Asset Type', lm.primary.type], ['Suggested Title', lm.primary.title], ['Target Audience Stage', lm.primary.stage], ['Funnel Role', lm.primary.funnel_role || 'Lead capture, email list entry'], ['Placement', lm.primary.placement], ['What It Should Contain', (lm.primary.contents || []).map((x, i) => `${i + 1}) ${x}`).join(' ')], ['Why This Asset', lm.primary.why]]);
    (lm.secondary || []).forEach((s, i) => {
        r6 = sectionBar(w6, r6, `SECONDARY MOFU TOUCHPOINT ${i + 1}`);
        r6 = labels(w6, r6, [['Asset Type', s.type], ['Suggested Title', s.title], ['Funnel Role', s.funnel_role || 'MOFU nurture / list warm-up'], ['Attaches To', s.attaches_to], ['What It Should Contain', join(s.contents, ' ')]]);
    });
    widths(w6, [26, 120]);

    // ── Priority Pages ──
    const w7 = wb.addWorksheet('Priority Pages');
    headerRow(w7, 1, ['Needed By', 'Page', 'URL', 'Type', 'Target Keyword', 'Meta Title (≤60)', 'Meta Chars', 'Why / Dependency', 'Status']);
    (c.priority_pages || []).forEach((x, i) => {
        const row = dataRow(w7, i + 2, [x.needed_by, x.page, x.url, x.type, x.target_keyword ? `${x.target_keyword}${x.volume ? ` (${x.volume})` : ' (no tool data)'}` : '—', x.meta_title || '—', null, x.why, x.status]);
        row.getCell(7).value = { formula: `IF(F${i + 2}="—","",LEN(F${i + 2}))`, result: x.meta_title ? x.meta_title.length : '' };
    });
    w7.views = [{ state: 'frozen', ySplit: 1 }];
    widths(w7, [12, 32, 34, 14, 34, 46, 7, 60, 10]);

    // ── Extra: AI Visibility Plan ──
    const w8 = wb.addWorksheet('AI Visibility Plan');
    headerRow(w8, 1, ['#', 'Page (H1)', 'AI Answer Target (question form)', 'Conversational Variants', 'Extractable Answer Block (40–75 words)', 'Citable Asset', 'Question-Format H2s', 'Schema Types', 'Off-Site Support', 'Currently Cited (AI Overview)']);
    sched.forEach((x, i) => dataRow(w8, i + 2, [i + 1, x.h1, x.ai?.answer_target, join(x.ai?.variants), x.ai?.answer_block, x.ai?.citable_asset, join(x.ai?.h2s), join(x.ai?.schema, ', '), join(x.ai?.offsite), x.serp_checked ? (join(x.currently_cited, ', ') || 'No AI Overview') : 'not checked']));
    w8.views = [{ state: 'frozen', ySplit: 1 }];
    widths(w8, [5, 44, 40, 40, 60, 32, 50, 18, 40, 30]);

    // ── Extra: Niche Intelligence ──
    const w9 = wb.addWorksheet('Niche Intelligence');
    const d = c.dossier || {};
    let r9 = sectionBar(w9, 1, 'BUSINESS SNAPSHOT', 6);
    const bs = d.business_snapshot || {};
    r9 = labels(w9, r9, [['Website', project.client_domain], ['Niche', bs.niche], ['Offers', bs.offers], ['Goal', bs.goal], ['Business type', bs.business_type], ['Target geo', bs.target_geo], ['Positioning', c.positioning]]);
    const block = (titleText, headers, rows) => {
        r9 = sectionBar(w9, r9, titleText, headers.length);
        headerRow(w9, r9++, headers);
        rows.forEach(rw => dataRow(w9, r9++, rw));
        r9++;
    };
    block('SERP & AI FINDINGS', ['Query', 'AI Overview?', 'Cited Sources', 'Top 5', 'Dominant Format', 'Gap Identified'], (d.serp_findings || []).map(s => [s.query, s.ai_overview ? 'Yes' : 'No', join(s.aio_cited, ', '), (s.top5 || []).map((h, i) => `${h} (${s.top5_types?.[i] || ''})`).join(', '), s.format, s.gap]));
    block('QUERY LANDSCAPE', ['Theme', 'Question / Query', 'Source', 'Funnel', 'Awareness'], (d.query_landscape || []).map(q => [q.theme, q.query, q.source, q.funnel, q.awareness]));
    block('PAIN LANGUAGE', ['Customer Phrasing', 'Industry Term', 'Where Found'], (d.pain_language || []).map(x => [x.customer, x.industry, x.where]));
    block('BUYING JOURNEY', ['Stage', 'Trigger', 'What They Search', 'What They Need', 'Main Objection'], (d.buying_journey || []).map(x => [x.stage, x.trigger, x.search, x.need, x.objection]));
    block('COMPETITOR GAP', ['Competitor', 'Owns', 'Thin', 'Missing', 'Opportunity'], (d.competitor_gap || []).map(x => [x.competitor, x.owns, x.thin, x.missing, x.opportunity]));
    block('ENTITY MAP', ['Central', 'Connected Entity', 'Type', 'Covered?', 'Priority'], (d.entity_map?.connected || []).map(e => [d.entity_map.central, e.entity, e.type, e.covered, e.priority]));
    block('DEMAND MODE PER PILLAR', ['Pillar', 'Mode', 'Evidence', 'Reasoning'], (c.pillars || []).map(x => [x.name, x.demand_mode, x.evidence, x.reasoning]));
    widths(w9, [30, 40, 40, 44, 30, 44]);

    // ── Extra: Methodology (+ website changes, roadmap) ──
    const w10 = wb.addWorksheet('Methodology');
    const m = c.methodology || {};
    let r10 = 1;
    for (const [titleText, list] of [['DATA SOURCES USED', m.data_sources], ['VERIFIED', m.verified], ['ASSUMED', m.assumed], ['MEASUREMENT PLAN', m.measurement], ['REVIEW TRIGGERS', m.review_triggers], ['LIMITATIONS', m.limitations]]) {
        r10 = sectionBar(w10, r10, titleText);
        r10 = labels(w10, r10, (list || []).map((v, i) => [`${i + 1}`, v]));
    }
    r10 = sectionBar(w10, r10, 'HOW PRIORITY WAS DECIDED');
    r10 = labels(w10, r10, [['Logic', m.priority_logic]]);
    if (m.service_fit) {
        const sf = m.service_fit;
        r10 = sectionBar(w10, r10, 'SERVICE FIT – ONLY WHAT THE CLIENT SELLS');
        r10 = labels(w10, r10, [['Client sells', join(sf.offers, ', ')], ...(sf.not_offered?.length ? [['Not offered – not planned', join(sf.not_offered, ', ')]] : []),
            ...(sf.removed || []).map(x => [`Removed: ${x.keyword}`, `${x.title ? `${x.title} – ` : ''}${x.why}`])]);
        r10 = sectionBar(w10, r10, 'ALREADY PUBLISHED – NEW POST NOT NEEDED (KEYWORD → REFRESH)');
        r10 = labels(w10, r10, (sf.already_published || []).map(x => [x.keyword, `“${x.new_title}” is already covered by “${x.existing}” → refresh that post`]));
        if (sf.merged_same_topic?.length) {
            r10 = sectionBar(w10, r10, 'SAME TOPIC – POSTS MERGED (ONE ARTICLE ANSWERS BOTH)');
            r10 = labels(w10, r10, sf.merged_same_topic.map(x => [x.keyword, `“${x.merged}” merged into “${x.kept}”`]));
        }
        if (sf.no_real_search?.length) {
            r10 = sectionBar(w10, r10, 'NO REAL SEARCHES – AI KEYWORD IDEAS FIXED OR DROPPED');
            r10 = labels(w10, r10, sf.no_real_search.map(x => [x.keyword, x.replaced_by ? `“${x.title}” now targets the real search “${x.replaced_by}”` : `“${x.title}” dropped – nobody searches this`]));
        }
    }
    r10 = sectionBar(w10, r10, 'WEBSITE CHANGES');
    r10 = labels(w10, r10, (c.site_changes || []).map(s => [`${s.priority.toUpperCase()} – ${s.area}`, `${s.issue} → ${s.fix}`]));
    r10 = sectionBar(w10, r10, 'ROADMAP');
    labels(w10, r10, (c.roadmap || []).map(x => [`${x.period} – ${x.focus}`, join(x.tasks, '\n')]));
    widths(w10, [30, 120]);

    return wb.xlsx.writeBuffer();
};

module.exports = { buildV3 };
