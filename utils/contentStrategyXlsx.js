/**
 * Content strategy → XLSX in the content-strategist skill's 6-tab format (references/xlsx-spec.md):
 * 1 Niche Intelligence · 2 Cluster Map · 3 Content Calendar (title QA columns) · 4 AI Visibility Plan · 5 Lead Magnet Rec · 6 Methodology
 */
const ExcelJS = require('exceljs');

const C = { header: 'FF1F3864', section: 'FF2E4057', alt: 'FFF5F5F5', TOFU: 'FFE2EFDA', MOFU: 'FFFFF2CC', BOFU: 'FFFCE4D6', pillar: 'FFD6E4F0', fail: 'FFFFC7CE', failText: 'FF9C0006' };
const FONT = { name: 'Arial', size: 10 };
const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const yn = (b) => (b ? 'Y' : 'N');
const join = (a, sep = '; ') => (Array.isArray(a) ? a.filter(Boolean).join(sep) : a || '');

/** A table: header row (dark blue, white bold, frozen if first), rows, auto widths (max ~60), wrap */
const table = (ws, startRow, headers, rows, { freeze = false, rowStyle } = {}) => {
    const hr = ws.getRow(startRow);
    headers.forEach((h, i) => {
        const c = hr.getCell(i + 1);
        c.value = h; c.font = { ...FONT, bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = fill(C.header);
        c.alignment = { vertical: 'middle', wrapText: true };
    });
    if (freeze) ws.views = [{ state: 'frozen', ySplit: startRow }];
    rows.forEach((r, ri) => {
        const row = ws.getRow(startRow + 1 + ri);
        r.forEach((v, i) => {
            const c = row.getCell(i + 1);
            c.value = v === null || v === undefined ? '' : v;
            c.font = FONT; c.alignment = { vertical: 'top', wrapText: true };
            if (ri % 2 === 1) c.fill = fill(C.alt);
        });
        if (rowStyle) rowStyle(row, ri);
    });
    headers.forEach((h, i) => {
        const col = ws.getColumn(i + 1);
        const longest = Math.max(String(h).length, ...rows.map(r => String(r[i] ?? '').length));
        col.width = Math.max(col.width || 0, Math.min(60, Math.max(10, longest + 2)));
    });
    return startRow + rows.length + 2;
};

/** A section title bar across `span` columns */
const section = (ws, row, title, span = 6) => {
    ws.mergeCells(row, 1, row, span);
    const c = ws.getCell(row, 1);
    c.value = title; c.font = { ...FONT, bold: true, size: 11, color: { argb: 'FFFFFFFF' } }; c.fill = fill(C.section);
    return row + 1;
};

/** Label / value block */
const labels = (ws, row, pairs) => {
    for (const [k, v] of pairs) {
        const a = ws.getCell(row, 1), b = ws.getCell(row, 2);
        a.value = k; a.font = { ...FONT, bold: true }; a.alignment = { vertical: 'top', wrapText: true };
        b.value = v || ''; b.font = FONT; b.alignment = { vertical: 'top', wrapText: true };
        row++;
    }
    ws.getColumn(1).width = Math.max(ws.getColumn(1).width || 0, 28);
    ws.getColumn(2).width = Math.max(ws.getColumn(2).width || 0, 90);
    return row + 1;
};

const buildV2 = async (project, content) => {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Client Analyzer';
    const c = content, d = c.dossier || {}, pages = c.pages || [];

    // ── 1. Niche Intelligence ──
    const w1 = wb.addWorksheet('1. Niche Intelligence');
    let r = section(w1, 1, 'BUSINESS SNAPSHOT');
    const bs = d.business_snapshot || {};
    r = labels(w1, r, [['Website', project.client_domain], ['Niche', bs.niche], ['Offers', bs.offers], ['Goal', bs.goal], ['Business type', bs.business_type], ['Target geo', bs.target_geo],
        ['Summary', c.summary], ['Positioning', c.positioning]]);
    r = section(w1, r, 'QUERY LANDSCAPE');
    r = table(w1, r, ['Theme', 'Question / Query', 'Source', 'Funnel Stage', 'Awareness Level'], (d.query_landscape || []).map(q => [q.theme, q.query, q.source, q.funnel, q.awareness]));
    r = section(w1, r, 'PAIN LANGUAGE INVENTORY');
    r = table(w1, r, ['Customer Phrasing', 'Industry Term', 'Where Found'], (d.pain_language || []).map(x => [x.customer, x.industry, x.where]));
    r = section(w1, r, 'BUYING JOURNEY MAP');
    r = table(w1, r, ['Stage', 'Trigger', 'What They Search', 'What They Need', 'Main Objection'], (d.buying_journey || []).map(x => [x.stage, x.trigger, x.search, x.need, x.objection]));
    r = section(w1, r, 'SERP & AI FINDINGS');
    r = table(w1, r, ['Query', 'AI Overview?', 'Cited Sources', 'Top 5 Result Types', 'Dominant Format', 'Gap Identified'],
        (d.serp_findings || []).map(s => [s.query, s.ai_overview ? 'Yes' : 'No', join(s.aio_cited, ', '), (s.top5 || []).map((h, i) => `${h} (${s.top5_types?.[i] || ''})`).join(', '), s.format, s.gap]));
    r = section(w1, r, 'COMPETITOR GAP');
    r = table(w1, r, ['Competitor', 'Clusters Owned', 'Thin Areas', 'Missing Entirely', 'Opportunity'], (d.competitor_gap || []).map(x => [x.competitor, x.owns, x.thin, x.missing, x.opportunity]));
    r = section(w1, r, 'ENTITY MAP');
    r = table(w1, r, ['Central Entity', 'Connected Entity', 'Type', 'Covered?', 'Priority'], (d.entity_map?.connected || []).map(e => [d.entity_map.central, e.entity, e.type, e.covered, e.priority]));
    r = section(w1, r, 'DEMAND VERDICT');
    table(w1, r, ['Cluster', 'Demand Mode (A/B/C)', 'Evidence', 'Reasoning'], (c.clusters || []).map(x => [x.name, x.demand_mode, x.evidence, x.reasoning]));

    // ── 2. Cluster Map ──
    const w2 = wb.addWorksheet('2. Cluster Map');
    const byCluster = [...pages].sort((a, b) => String(a.cluster).localeCompare(String(b.cluster)) || (a.role === 'Pillar' ? -1 : 1));
    const clType = (name) => (c.clusters || []).find(x => x.name === name)?.type || '';
    table(w2, 1, ['Cluster Name', 'Cluster Type', 'Page Role', 'Page Title', 'Primary Keyword', 'Demand Evidence Score', 'Volume (if known)', 'Sub-Intents Covered', 'Entities Covered', 'Funnel Stage', 'Awareness Level', 'Links To', 'Zero-Volume Variants Absorbed'],
        byCluster.map(p => [p.cluster, clType(p.cluster), p.role, p.title, p.primary_keyword, p.des, p.volume === null || p.volume === undefined ? 'no tool data' : p.volume, join(p.sub_intents), join(p.entities), p.funnel, p.awareness, join(p.links_to), join(p.zero_volume_variants)]),
        { freeze: true, rowStyle: (row, i) => { const p = byCluster[i]; if (p.role === 'Pillar') row.eachCell(cell => { cell.fill = fill(C.pillar); cell.font = { ...FONT, bold: true }; }); } });

    // ── 3. Content Calendar ──
    const w3 = wb.addWorksheet('3. Content Calendar');
    const pr = { P1: 1, P2: 2, P3: 3 }, fo = { TOFU: 1, MOFU: 2, BOFU: 3 };
    const cal = [...pages].sort((a, b) => pr[a.priority] - pr[b.priority] || String(a.cluster).localeCompare(String(b.cluster)) || fo[a.funnel] - fo[b.funnel]);
    const st = c.stats || {};
    let r3 = section(w3, 1, 'SUMMARY', 17);
    r3 = labels(w3, r3, [['Total pieces', String(pages.length)], ['Funnel split', `TOFU ${st.funnel?.TOFU || 0} · MOFU ${st.funnel?.MOFU || 0} · BOFU ${st.funnel?.BOFU || 0}`],
        ['Demand mode (clusters)', `A ${st.demand_modes?.A || 0} · B ${st.demand_modes?.B || 0} · C ${st.demand_modes?.C || 0}`], ['Title QA failures', String(st.qa_fail || 0)]]);
    table(w3, r3, ['#', 'Content Title', 'Primary Keyword', 'KW in Title (Y/N)', 'KW in First 5 Words (Y/N)', 'Char Count', 'Title QA Pass', 'Demand Evidence Score', 'Search Volume', 'Funnel Stage', 'Awareness Level', 'Content Format', 'Emotional Hook Used', 'Sub-Intent Count', 'Priority', 'Cluster', 'Target Month', 'Notes'],
        cal.map((p, i) => [i + 1, p.title, p.primary_keyword, yn(p.qa?.kw_in_title), yn(p.qa?.first5), p.qa?.chars ?? p.title.length, p.qa?.pass ? 'PASS' : 'FAIL', p.des, p.volume ?? 'no tool data', p.funnel, p.awareness, p.format, p.hook, (p.sub_intents || []).length, p.priority, p.cluster, `Month ${p.month}`, p.notes]),
        { freeze: true, rowStyle: (row, i) => {
            const p = cal[i];
            row.getCell(10).fill = fill(C[p.funnel] || C.alt);
            if (!p.qa?.pass) row.eachCell(cell => { cell.fill = fill(C.fail); cell.font = { ...FONT, color: { argb: C.failText } }; });
        } });

    // ── 4. AI Visibility Plan ──
    const w4 = wb.addWorksheet('4. AI Visibility Plan');
    table(w4, 1, ['#', 'Page Title', 'AI Answer Target (question form)', 'Conversational Variants', 'Extractable Answer Block (40–75 words)', 'Citable Asset', 'Question-Format H2s', 'Schema Types', 'Off-Site Support', 'Currently Cited (AI Overview)'],
        cal.map((p, i) => [i + 1, p.title, p.ai?.answer_target, join(p.ai?.variants), p.ai?.answer_block, p.ai?.citable_asset, join(p.ai?.h2s), join(p.ai?.schema, ', '), join(p.ai?.offsite), p.serp_checked ? (join(p.currently_cited, ', ') || 'No AI Overview') : 'not checked']),
        { freeze: true });

    // ── 5. Lead Magnet Rec ──
    const w5 = wb.addWorksheet('5. Lead Magnet Rec');
    const lm = c.lead_magnets || {};
    let r5 = section(w5, 1, 'PRIMARY BOFU LEAD MAGNET', 2);
    if (lm.primary) r5 = labels(w5, r5, [['Asset Type', lm.primary.type], ['Suggested Title', lm.primary.title], ['Target Stage', lm.primary.stage], ['Funnel Role', 'Lead capture, list entry'],
        ['Placement', lm.primary.placement], ['What It Should Contain', join(lm.primary.contents, '\n')], ['Why This Asset', lm.primary.why], ['AI Citability', lm.primary.ai_citability]]);
    (lm.secondary || []).forEach((s, i) => {
        r5 = section(w5, r5, `SECONDARY MOFU TOUCHPOINT ${i + 1}`, 2);
        r5 = labels(w5, r5, [['Asset Type', s.type], ['Suggested Title', s.title], ['Funnel Role', 'MOFU nurture / list warm-up'], ['Attaches To', s.attaches_to], ['What It Should Contain', join(s.contents, '\n')]]);
    });

    // ── 6. Methodology ──
    const w6 = wb.addWorksheet('6. Methodology');
    const m = c.methodology || {};
    let r6 = section(w6, 1, 'DATA SOURCES USED', 2);
    r6 = labels(w6, r6, (m.data_sources || []).map((s, i) => [`Source ${i + 1}`, s]));
    r6 = section(w6, r6, 'DEMAND MODE PER CLUSTER', 2);
    r6 = labels(w6, r6, (m.demand_modes || []).map(x => [`${x.cluster} – ${x.mode}`, x.why]));
    r6 = section(w6, r6, 'VERIFIED VS ASSUMED', 2);
    r6 = labels(w6, r6, [...(m.verified || []).map(v => ['Verified', v]), ...(m.assumed || []).map(v => ['Assumed', v])]);
    r6 = section(w6, r6, 'HOW PRIORITY WAS DECIDED', 2);
    r6 = labels(w6, r6, [['Logic', m.priority_logic]]);
    r6 = section(w6, r6, 'MEASUREMENT PLAN', 2);
    r6 = labels(w6, r6, (m.measurement || []).map((v, i) => [`KPI ${i + 1}`, v]));
    r6 = section(w6, r6, 'REVIEW TRIGGERS', 2);
    r6 = labels(w6, r6, (m.review_triggers || []).map((v, i) => [`Trigger ${i + 1}`, v]));
    r6 = section(w6, r6, 'LIMITATIONS', 2);
    r6 = labels(w6, r6, (m.limitations || []).map((v, i) => [`Limitation ${i + 1}`, v]));
    // our extras (not part of the skill's spec, useful for the team)
    r6 = section(w6, r6, 'EXTRA – WEBSITE CHANGES', 2);
    r6 = labels(w6, r6, (c.site_changes || []).map(s => [`${s.priority.toUpperCase()} – ${s.area}`, `${s.issue} → ${s.fix}`]));
    r6 = section(w6, r6, 'EXTRA – ROADMAP', 2);
    labels(w6, r6, (c.roadmap || []).map(x => [`${x.period} – ${x.focus}`, join(x.tasks, '\n')]));

    return wb.xlsx.writeBuffer();
};

module.exports = { buildWorkbook: (project, content) => (content?.version === 3 ? require("./contentStrategyXlsxV3").buildV3(project, content) : buildV2(project, content)) };
