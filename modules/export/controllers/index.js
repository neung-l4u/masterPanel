/**
 * Data Export — report builder (Salesforce-style).
 * Pick a table, tick columns (incl. columns of related tables: joins are automatic), add filter cards,
 * sort from the grid header. The builder writes SQL; the server runs it read-only and logs every run.
 */
const API = '../models/api.php';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const q = (name) => '`' + String(name).replace(/`/g, '``') + '`';
const fmt = (n) => Number(n).toLocaleString('en-US');

function post(act, data = {}) {
    const fd = new FormData();
    for (const [k, v] of Object.entries(data)) fd.append(k, v);
    return fetch(`${API}?act=${act}`, { method: 'POST', body: fd, headers: { 'X-Requested-With': 'fetch' } });
}
async function errorText(res) {
    const t = await res.text();
    try { return JSON.parse(t).error || t; } catch (e) { return t || `HTTP ${res.status}`; }
}
function store(key, val) {   // per-viewer convenience only; storage may be blocked
    try { if (val === undefined) return JSON.parse(localStorage.getItem(key) || 'null'); localStorage.setItem(key, JSON.stringify(val)); } catch (e) { return null; }
}

/* ================= schema + relations ================= */
let S = { schema: {}, rows: {}, fks: [] };
const colsOf = (db, table) => S.schema[db]?.[table] || [];

// Columns whose name doesn't say which table they point at. Key = "column" (any table) or "table.column", lower case.
// Checked against real data (matching rows) before adding; add more here when found.
// Not here on purpose: websiteList.wOwner is the shop owner's name, not a staff id.
const MANUAL = {
    ...Object.fromEntries(['projectowner', 'createby', 'updateby', 'deleteby', 'create_by', 'update_by', 'delete_by']
        .map((c) => [c, ['staffs', 'sID']])),
    svid: ['L4UServers', 'svID'],                              // websiteList, disk_usage
    'websitelist.windustry': ['tb_shopType', 'id'],
    'websitelist.wtemplateused': ['WebsiteTemplate', 'id'],
};

/** fkColumn -> {db, table, refCol}: real foreign keys, then the list above, then names like countryID -> Countries.id */
function relationsOf(db, table) {
    const out = {};
    const cols = colsOf(db, table);
    for (const [d, t, c, rd, rt, rc] of S.fks) if (d === db && t === table && S.schema[rd]?.[rt]) out[c] = { db: rd, table: rt, refCol: rc };
    for (const [c] of cols) {
        const m = MANUAL[`${table}.${c}`.toLowerCase()] || MANUAL[c.toLowerCase()];
        if (m && !out[c] && m[0] !== table && S.schema[db][m[0]]) out[c] = { db, table: m[0], refCol: m[1] };
    }
    const tables = Object.keys(S.schema[db]);
    for (const [c, , key] of cols) {
        const m = c.match(/^(.+?)_?id$/i);
        if (out[c] || key === 'PRI' || !m) continue;
        // also without a one-letter column prefix: wDomainProvidersID -> DomainProviders
        const stems = [m[1], m[1].replace(/^[a-z](?=[A-Z])/, '')].map((s) => s.toLowerCase());
        const cand = stems.flatMap((stem) => [stem, stem + 's', stem + 'es', stem.replace(/y$/, 'ies'), 'tb_' + stem, 'tb_' + stem + 's']);
        const t = tables.find((x) => x !== table && cand.includes(x.toLowerCase()));
        if (!t) continue;
        const tc = colsOf(db, t);
        const refCol = tc.find(([, , k]) => k === 'PRI')?.[0] || tc.find(([n]) => n.toLowerCase() === 'id')?.[0]
            || tc.find(([n]) => n.toLowerCase() === c.toLowerCase())?.[0];
        if (refCol) out[c] = { db, table: t, refCol };
    }
    return out;
}

/* ================= report state ================= */
// ref = { via: null | fkColumnOnBase, col, path?: ['key', 0, 'sub'], k?: 'text'|'num'|'date' }
// path/k only for a field inside a JSON column; k is guessed from sampled values (the DB type is just "text")
const R = { base: null, cols: [], filters: [], sort: null, match: 'AND' };
let rels = {};
let manual = false;      // user edited the SQL by hand: builder stops writing it
let editing = null;      // index of the filter card being edited

const key = (r) => JSON.stringify([r.via || '', r.col, r.path || []]);
const same = (a, b) => a && b && key(a) === key(b);
const pathLabel = (p) => p.map((x) => (typeof x === 'number' ? `[${x}]` : '.' + x)).join('');
// header text: dataLogs(Country), product(quotation[0].date)
const label = (r) => (r.via ? `${r.via} → ` : '') + (r.path ? `${r.col}(${pathLabel(r.path).replace(/^\./, '')})` : r.col);
const alias = (r) => (r.via ? 'j_' + r.via : 't');
const jsonPath = (p) => '$' + p.map((x) => (typeof x === 'number' ? `[${x}]` : `."${x.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)).join('');
/** SELECT expression. JSON fields: JSON_VALID guard so one broken row gives NULL instead of failing the query. */
function expr(r) {
    const c = `${q(alias(r))}.${q(r.col)}`;
    return r.path ? `IF(JSON_VALID(${c}), JSON_UNQUOTE(JSON_EXTRACT(${c}, ${lit(jsonPath(r.path))})), NULL)` : c;
}
// WHERE / ORDER BY: a JSON number comes out as text ("10" < "9"), so compare it as a number
const cmp = (r) => (r.path && r.k === 'num' ? `(${expr(r)} + 0)` : expr(r));
const tableOf = (r) => (r.via ? rels[r.via] : R.base);
const dbType = (r) => colsOf(tableOf(r).db, tableOf(r).table).find(([c]) => c === r.col)?.[1] || '';
const typeOf = (r) => (r.path ? `json ${r.k || 'text'}` : dbType(r));
const NUM = ['tinyint', 'smallint', 'mediumint', 'int', 'bigint', 'decimal', 'float', 'double'];
const DATE = ['date', 'datetime', 'timestamp'];
const TEXTY = ['json', 'text', 'tinytext', 'mediumtext', 'longtext', 'varchar'];
const kind = (r) => (r.path ? r.k || 'text' : NUM.includes(dbType(r)) ? 'num' : DATE.includes(dbType(r)) ? 'date' : 'text');

/* ================= filters: operators ================= */
const lit = (v) => "'" + String(v).replace(/\\/g, '\\\\').replace(/'/g, "''") + "'";
const like = (v) => String(v).replace(/[\\%_]/g, '\\$&');
const MONTH = "DATE_FORMAT(CURDATE(), '%Y-%m-01')";
// n = how many values the operator needs (0, 1 or 2)
const OPS = {
    text: {
        is: { t: 'is', n: 1, sql: (c, a) => `${c} = ${lit(a)}` },
        is_not: { t: 'is not', n: 1, sql: (c, a) => `(${c} <> ${lit(a)} OR ${c} IS NULL)` },
        contains: { t: 'contains', n: 1, sql: (c, a) => `${c} LIKE ${lit('%' + like(a) + '%')}` },
        not_contains: { t: 'does not contain', n: 1, sql: (c, a) => `(${c} NOT LIKE ${lit('%' + like(a) + '%')} OR ${c} IS NULL)` },
        starts: { t: 'starts with', n: 1, sql: (c, a) => `${c} LIKE ${lit(like(a) + '%')}` },
        empty: { t: 'is empty', n: 0, sql: (c) => `(${c} IS NULL OR ${c} = '')` },
        not_empty: { t: 'is not empty', n: 0, sql: (c) => `(${c} IS NOT NULL AND ${c} <> '')` },
    },
    num: {
        is: { t: '=', n: 1, sql: (c, a) => `${c} = ${lit(a)}` },
        is_not: { t: '≠', n: 1, sql: (c, a) => `(${c} <> ${lit(a)} OR ${c} IS NULL)` },
        gt: { t: '>', n: 1, sql: (c, a) => `${c} > ${lit(a)}` },
        gte: { t: '≥', n: 1, sql: (c, a) => `${c} >= ${lit(a)}` },
        lt: { t: '<', n: 1, sql: (c, a) => `${c} < ${lit(a)}` },
        lte: { t: '≤', n: 1, sql: (c, a) => `${c} <= ${lit(a)}` },
        between: { t: 'between', n: 2, sql: (c, a, b) => `${c} BETWEEN ${lit(a)} AND ${lit(b)}` },
        // no = '' here: MariaDB casts '' to 0 on a number column and would match real zeros
        empty: { t: 'is empty', n: 0, sql: (c) => `${c} IS NULL` },
        not_empty: { t: 'is not empty', n: 0, sql: (c) => `${c} IS NOT NULL` },
    },
    date: {
        today: { t: 'today', n: 0, sql: (c) => `${c} >= CURDATE() AND ${c} < CURDATE() + INTERVAL 1 DAY` },
        last7: { t: 'last 7 days', n: 0, sql: (c) => `${c} >= CURDATE() - INTERVAL 6 DAY AND ${c} < CURDATE() + INTERVAL 1 DAY` },
        last30: { t: 'last 30 days', n: 0, sql: (c) => `${c} >= CURDATE() - INTERVAL 29 DAY AND ${c} < CURDATE() + INTERVAL 1 DAY` },
        this_month: { t: 'this month', n: 0, sql: (c) => `${c} >= ${MONTH} AND ${c} < ${MONTH} + INTERVAL 1 MONTH` },
        last_month: { t: 'last month', n: 0, sql: (c) => `${c} >= ${MONTH} - INTERVAL 1 MONTH AND ${c} < ${MONTH}` },
        this_year: { t: 'this year', n: 0, sql: (c) => `${c} >= MAKEDATE(YEAR(CURDATE()), 1) AND ${c} < MAKEDATE(YEAR(CURDATE()) + 1, 1)` },
        between: { t: 'between dates', n: 2, sql: (c, a, b) => `${c} >= ${lit(a)} AND ${c} < ${lit(b)} + INTERVAL 1 DAY` },
        on: { t: 'on', n: 1, sql: (c, a) => `${c} >= ${lit(a)} AND ${c} < ${lit(a)} + INTERVAL 1 DAY` },
        before: { t: 'before', n: 1, sql: (c, a) => `${c} < ${lit(a)}` },
        after: { t: 'after', n: 1, sql: (c, a) => `${c} >= ${lit(a)} + INTERVAL 1 DAY` },
        empty: { t: 'is empty', n: 0, sql: (c) => `${c} IS NULL` },
        not_empty: { t: 'is not empty', n: 0, sql: (c) => `${c} IS NOT NULL` },
    },
};
const opOf = (f) => OPS[kind(f.ref)][f.op];
const complete = (f) => { const o = opOf(f); return o && (o.n < 1 || f.a !== '') && (o.n < 2 || f.b !== ''); };
const summary = (f) => {
    const o = opOf(f);
    if (!complete(f)) return '<span class="text-muted">no value yet</span>';
    return esc(o.t) + (o.n >= 1 ? ` “${esc(f.a)}”` : '') + (o.n === 2 ? ` to “${esc(f.b)}”` : '');
};

/* ================= SQL ================= */
function fromSql(refs) {
    const vias = [...new Set(refs.filter((r) => r && r.via).map((r) => r.via))];
    let s = `FROM ${q(R.base.db)}.${q(R.base.table)} AS \`t\``;
    for (const v of vias) {
        const r = rels[v];
        s += `\nLEFT JOIN ${q(r.db)}.${q(r.table)} AS ${q('j_' + v)} ON ${q('j_' + v)}.${q(r.refCol)} = \`t\`.${q(v)}`;
    }
    return s;
}

function buildSql() {
    if (!R.base || manual) return;
    if (!R.cols.length) { $('#sql').value = ''; return; }
    const done = R.filters.filter(complete);
    let s = `SELECT ${R.cols.map((r) => `${expr(r)} AS ${q(label(r))}`).join(',\n       ')}\n`
        + fromSql([...R.cols, ...done.map((f) => f.ref), R.sort?.ref]);
    // each condition in brackets: date ranges are "a AND b" and must not mix with an OR between cards
    if (done.length) s += '\nWHERE ' + done.map((f) => `(${opOf(f).sql(cmp(f.ref), f.a, f.b)})`).join(`\n  ${R.match} `);
    if (R.sort) s += `\nORDER BY ${cmp(R.sort.ref)} ${R.sort.dir}`;
    $('#sql').value = s;
}

/* ================= run / preview / download ================= */
let seq = 0;
let last = null;         // last preview response
let timer = null;

function changed() {      // any builder change
    markDirty();
    buildSql();
    renderSide();
    if ($('#auto').checked) { clearTimeout(timer); timer = setTimeout(() => run('preview'), 600); }
    else banner('<i class="bi bi-arrow-repeat"></i> Changes pending. Press <b>Run</b> to refresh the preview', 'muted');
}

function banner(html, kind = 'muted') { $('#banner').innerHTML = `<span class="text-${kind}">${html}</span>`; }

async function run(format) {
    const sql = $('#sql').value.trim();
    if (!sql) return banner(R.base ? 'Pick at least 1 column' : 'Pick a data source with "Choose data…" above', 'danger');
    const my = ++seq;
    const cols = R.cols.slice();   // what this preview's headers will be, even if R.cols changes meanwhile
    const buttons = document.querySelectorAll('[data-format]');
    if (format !== 'preview') buttons.forEach((b) => (b.disabled = true));
    banner('<span class="spinner-border spinner-border-sm"></span> Loading…');
    try {
        const res = await post('run', { sql, format });
        if (my !== seq && format === 'preview') return;          // a newer preview is on its way
        if (!res.ok) return banner(`<i class="bi bi-exclamation-triangle"></i> ${esc(await errorText(res))}`, 'danger');
        if (format === 'preview') return showPreview(await res.json(), cols);

        const blob = await res.blob();
        const name = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || `export.${format}`;
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: name });
        a.click();
        URL.revokeObjectURL(a.href);
        const cut = res.headers.get('X-Export-Truncated') === '1';
        banner(`<i class="bi bi-check-circle"></i> Downloaded ${esc(name)} · ${fmt(res.headers.get('X-Export-Rows'))} rows`
            + (cut ? ' <b class="text-danger">(over the limit, not all rows: add filters and download again)</b>' : ''), cut ? 'warning' : 'success');
    } catch (e) {
        banner(esc(String(e)), 'danger');
    } finally {
        buttons.forEach((b) => (b.disabled = false));
    }
}

let shown = [];          // refs behind the grid headers currently on screen

function showPreview(d, cols) {
    last = d;
    const total = d.total;
    let msg = d.truncated
        ? `Previewing ${fmt(d.rows.length)} rows` + (total !== null ? ` of <b>${fmt(total)}</b> total` : ' (first rows only)')
        : `<b>${fmt(d.rows.length)}</b> rows`;
    let kindCls = 'muted';
    if (total !== null && total > d.downloadLimit) {
        msg += ` · <b>Downloads are capped at ${fmt(d.downloadLimit)} rows</b>, add filters to get everything`;
        kindCls = 'warning-emphasis';
    }
    banner(`<i class="bi bi-check-circle text-success"></i> ${msg}`, kindCls);

    const mapped = !manual && d.cols.length === cols.length;   // header i <-> cols[i]
    shown = mapped ? cols : [];
    const head = d.cols.map((c, i) => {
        if (!mapped) return `<th>${esc(c)}</th>`;
        const r = cols[i];
        const s = same(R.sort?.ref, r) ? `<i class="bi bi-arrow-${R.sort.dir === 'ASC' ? 'up' : 'down'}"></i>` : '';
        return `<th draggable="true" data-drag="${i}" title="Drag to move column">${esc(c)} ${s}<span class="dropdown d-inline-block">
            <button class="dropdown-toggle" data-bs-toggle="dropdown" data-bs-popper-config='{"strategy":"fixed"}' aria-label="Column options for ${esc(c)}"><i class="bi bi-caret-down-fill"></i></button>
            <ul class="dropdown-menu shadow-sm">
              <li><button class="dropdown-item" data-act="asc" data-i="${i}"><i class="bi bi-sort-up"></i> Sort ascending</button></li>
              <li><button class="dropdown-item" data-act="desc" data-i="${i}"><i class="bi bi-sort-down"></i> Sort descending</button></li>
              <li><button class="dropdown-item" data-act="filter" data-i="${i}"><i class="bi bi-funnel"></i> Filter by this column</button></li>
              <li><hr class="dropdown-divider"></li>
              <li><button class="dropdown-item text-danger" data-act="remove" data-i="${i}"><i class="bi bi-eye-slash"></i> Remove column</button></li>
            </ul></span></th>`;
    }).join('');
    const body = d.rows.map((row, n) => `<tr><td class="rn">${n + 1}</td>${row.map((v) =>
        `<td title="${esc(v)}">${v === null ? '<span class="text-muted">—</span>' : esc(v)}</td>`).join('')}</tr>`).join('');
    $('#grid').innerHTML = d.rows.length
        ? `<table class="table table-sm table-hover"><thead><tr><th class="rn"></th>${head}</tr></thead><tbody>${body}</tbody></table>`
        : `<table class="table table-sm"><thead><tr><th class="rn"></th>${head}</tr></thead></table><div class="empty">No rows match the filters</div>`;
}

$('#grid').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const r = shown[b.dataset.i];
    if (!r) return;
    if (b.dataset.act === 'asc' || b.dataset.act === 'desc') R.sort = { ref: r, dir: b.dataset.act.toUpperCase() };
    if (b.dataset.act === 'remove') { R.cols = R.cols.filter((c) => !same(c, r)); if (same(R.sort?.ref, r)) R.sort = null; }
    if (b.dataset.act === 'filter') { addFilter(r); bootstrap.Tab.getOrCreateInstance($('[data-bs-target="#tabFilters"]')).show(); }
    changed();
});

/* ================= table picker ================= */
function renderTables() {
    const f = $('#tableSearch').value.trim().toLowerCase();
    const recent = (store('ex_recent') || []).filter(([d, t]) => S.schema[d]?.[t]);
    const item = (d, t) => `<button class="dropdown-item d-flex" data-db="${esc(d)}" data-table="${esc(t)}">
        <span class="me-auto">${esc(t)}</span><small>~${fmt(S.rows[d]?.[t] ?? 0)} rows</small></button>`;
    let html = '';
    if (!f && recent.length) html += '<h6 class="dropdown-header">Recent</h6>' + recent.map(([d, t]) => item(d, t)).join('');
    for (const [d, tables] of Object.entries(S.schema)) {
        const names = Object.keys(tables).filter((t) => !f || t.toLowerCase().includes(f))
            .sort((a, b) => ((S.rows[d]?.[b] ?? 0) > 0) - ((S.rows[d]?.[a] ?? 0) > 0) || a.localeCompare(b));   // empty tables last
        if (names.length) html += `<h6 class="dropdown-header">${esc(d)}</h6>` + names.map((t) => item(d, t)).join('');
    }
    $('#tableList').innerHTML = html || '<div class="text-muted small px-2">No match</div>';
}

function setBase(db, table) {
    rels = relationsOf(db, table);
    Object.assign(R, { base: { db, table }, cols: colsOf(db, table).slice(0, 12).map(([c]) => ({ via: null, col: c })), filters: [], sort: null, match: 'AND' });
    $('#match').value = 'AND';
    manual = false;
    editing = null;
    $('#manualNote').classList.add('d-none');
    $('#tableBtn').textContent = table;
    store('ex_recent', [[db, table], ...(store('ex_recent') || []).filter(([d, t]) => !(d === db && t === table))].slice(0, 6));
    bootstrap.Dropdown.getOrCreateInstance($('#tableBtn')).hide();
    resetJson();
    changed();
    detectJson(null);
}

$('#tableList').addEventListener('click', (e) => { const b = e.target.closest('[data-table]'); if (b) setBase(b.dataset.db, b.dataset.table); });
$('#tableSearch').addEventListener('input', renderTables);
$('#tablePicker').addEventListener('shown.bs.dropdown', () => $('#tableSearch').focus());
$('#tableSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#tableList [data-table]')?.click(); });

/* ================= JSON columns: detect from a sample, list the fields inside ================= */
// groupKey ('' = base table, else the via column) -> 'loading' | { col: [{path, k}] }
const jsonInfo = {};
// Every column is offered, passwords included (owner's decision 2026-11-26): the control is exportLogs, which records
// who pulled which SQL. A former name-based denylist of password/card fields was removed on purpose.
const MAX_JSON_FIELDS = 150;
const MAX_JSON_DEPTH = 6;   // each key and each [0] is one level: product.quotation[0].detail[0].company = 5

/** Leaf paths of a parsed JSON value. Arrays: only the first element is walked ([0]), deeper arrays stay as raw JSON. */
function walkJson(v, path, out, depth = 0) {
    if (out.size >= MAX_JSON_FIELDS) return;
    if (Array.isArray(v) && v.length && typeof v[0] === 'object' && v[0] !== null && depth < MAX_JSON_DEPTH) return walkJson(v[0], [...path, 0], out, depth + 1);
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < MAX_JSON_DEPTH) {
        for (const [k, x] of Object.entries(v)) walkJson(x, [...path, k], out, depth + 1);
        return;
    }
    if (!path.length) return;
    const k = typeof v === 'number' ? 'num' : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? 'date' : 'text';
    const id = JSON.stringify(path);
    const seen = out.get(id);
    // a field is num/date only if every sampled non-empty value was; anything mixed is text
    if (v === null || v === '') { if (!seen) out.set(id, { path, k: null }); return; }
    out.set(id, { path, k: !seen || seen.k === null || seen.k === k ? k : 'text' });
}

/** Sample 100 rows of the text columns of one table (base or a relation) and keep those that hold JSON objects. */
async function detectJson(via) {
    const g = via || '';
    if (jsonInfo[g]) return;
    const t = via ? rels[via] : R.base;
    const cols = colsOf(t.db, t.table).filter(([, type]) => TEXTY.includes(type)).map(([c]) => c);
    if (!cols.length) { jsonInfo[g] = {}; return; }
    jsonInfo[g] = 'loading';
    const baseAt = R.base;   // the user may switch tables while the sample loads
    const refs = cols.map((col) => ({ via: via || null, col }));
    // goes through `run`, so the sample read is logged like any other
    const sql = `SELECT ${refs.map((r) => `${expr(r)} AS ${q(r.col)}`).join(', ')}\n${fromSql(refs)}\nLIMIT 100`;
    const res = await post('run', { sql, format: 'preview' });
    if (R.base !== baseAt) return;
    const found = {};
    if (res.ok) {
        const d = await res.json();
        d.cols.forEach((col, i) => {
            const vals = d.rows.map((row) => row[i]).filter((v) => v !== null && v !== '');
            const parsed = vals.map((v) => { try { return /^\s*[[{]/.test(v) ? JSON.parse(v) : undefined; } catch (e) { return undefined; } })
                .filter((v) => v !== undefined);
            if (!parsed.length || parsed.length < vals.length * 0.8) return;   // mostly JSON, or not a JSON column
            const out = new Map();
            parsed.forEach((v) => walkJson(v, [], out));
            const fields = [...out.values()].map((x) => ({ path: x.path, k: x.k || 'text' }));
            if (fields.length) found[col] = fields;
        });
    }
    jsonInfo[g] = found;
    rememberJsonRefs([...R.cols, ...R.filters.map((f) => f.ref), R.sort?.ref]);
    // a raw JSON column already in the report becomes one column per field, in the same place
    const before = R.cols.length;
    const raw = R.cols.some((c) => !c.path && (c.via || '') === g && found[c.col]);
    R.cols = R.cols.flatMap((c) => (!c.path && (c.via || '') === g && found[c.col] ? fieldsOf(c).filter((f) => !R.cols.some((x) => same(x, f))) : [c]));
    if (raw || R.cols.length !== before) changed(); else renderSide();
}
/** Field refs of a JSON column (empty if the column isn't JSON or hasn't been sampled). */
function fieldsOf(r) {
    const info = jsonInfo[r.via || ''];
    return (info && info !== 'loading' ? info[r.col] || [] : []).map((f) => ({ via: r.via || null, col: r.col, path: f.path, k: f.k }));
}
function resetJson() { for (const k of Object.keys(jsonInfo)) delete jsonInfo[k]; }

/** After loading a saved report: JSON fields already in use must show up even before a sample is taken. */
function rememberJsonRefs(refs) {
    for (const r of refs) {
        if (!r?.path) continue;
        const g = r.via || '';
        if (!jsonInfo[g] || jsonInfo[g] === 'loading') continue;
        const list = (jsonInfo[g][r.col] ||= []);
        if (!list.some((x) => JSON.stringify(x.path) === JSON.stringify(r.path))) list.push({ path: r.path, k: r.k || 'text' });
    }
}

/* ================= side panel: columns ================= */
// Every ref rendered in a list is indexed here, so clicks resolve data-key back to the exact ref (incl. path/k)
const refIndex = new Map();
function withJson(via, cols) {   // column refs, each JSON column followed by its fields
    const info = jsonInfo[via || ''];
    const out = [];
    for (const [c] of cols) {
        const fields = info && info !== 'loading' ? info[c] : null;
        out.push({ via, col: c, isJson: !!fields });
        for (const f of fields || []) out.push({ via, col: c, path: f.path, k: f.k });
    }
    for (const r of out) { const { isJson, ...ref } = r; refIndex.set(key(ref), ref); }
    return out;
}
const pick = (k) => refIndex.get(k);

function fieldGroups() {   // [{title, refs:[ref]}] base first, then one group per relation
    const g = [{ title: R.base.table, sub: jsonInfo[''] === 'loading' ? 'checking JSON…' : '', refs: withJson(null, colsOf(R.base.db, R.base.table)) }];
    for (const [via, r] of Object.entries(rels)) {
        g.push({ title: `${via} → ${r.table}`, sub: jsonInfo[via] === 'loading' ? 'checking JSON…' : 'related', via, refs: withJson(via, colsOf(r.db, r.table)) });
    }
    return g;
}
const fieldText = (r) => (r.path ? pathLabel(r.path).replace(/^\./, '') : r.col);
const matches = (r, g, f) => !f || label(r).toLowerCase().includes(f) || g.title.toLowerCase().includes(f);

function renderSide() {
    const has = !!R.base;
    for (const [e, b] of [['#colsEmpty', '#colsBody'], ['#filtersEmpty', '#filtersBody']]) {
        $(e).classList.toggle('d-none', has);
        $(b).classList.toggle('d-none', !has);
    }
    $('#colCount').textContent = has ? R.cols.length : '';
    $('#filterCount').textContent = R.filters.length || '';
    if (!has) return;

    $('#selCols').innerHTML = R.cols.map((r, i) => `<div class="sel-col" draggable="true" data-drag="${i}" title="Drag to reorder">
        <i class="bi bi-grip-vertical grip"></i>
        <span class="name">${esc(label(r))}</span>
        <button data-move="-1" data-i="${i}" title="Move up" aria-label="Move ${esc(label(r))} up" ${i === 0 ? 'disabled' : ''}><i class="bi bi-chevron-up"></i></button>
        <button data-move="1" data-i="${i}" title="Move down" aria-label="Move ${esc(label(r))} down" ${i === R.cols.length - 1 ? 'disabled' : ''}><i class="bi bi-chevron-down"></i></button>
        <button data-rm="${i}" title="Remove" aria-label="Remove ${esc(label(r))}"><i class="bi bi-x-lg"></i></button></div>`).join('')
        || '<div class="text-muted small">No columns selected</div>';

    const f = $('#fieldSearch').value.trim().toLowerCase();
    const picked = new Set(R.cols.map(key));
    $('#fieldGroups').innerHTML = fieldGroups().map((g, gi) => {
        const refs = g.refs.filter((r) => matches(r, g, f) || (r.isJson && g.refs.some((x) => x.path && x.col === r.col && matches(x, g, f))));
        if (!refs.length) return '';
        const open = gi === 0 || f || refs.some((r) => picked.has(key(r)));
        return `<details class="group" data-via="${esc(g.via || '')}" ${open ? 'open' : ''}><summary>${esc(g.title)} <small>${esc(g.sub)}</small></summary>${
            refs.map((r) => {
                // JSON column checkbox = all of its fields: checked when all are in, "partial" when some are
                const n = r.isJson ? fieldsOf(r).filter((x) => picked.has(key(x))).length : 0;
                const on = r.isJson ? n > 0 && n === fieldsOf(r).length : picked.has(key(r));
                return `<label class="field${r.path ? ' jf' : ''}" title="${esc(label(r))}"><input type="checkbox" class="form-check-input m-0" data-key="${esc(key(r))}" ${on ? 'checked' : ''} ${r.isJson && n && !on ? 'data-partial' : ''}>
                ${r.isJson ? '<span class="badge text-bg-warning fw-normal">{ } JSON</span> ' : ''}${esc(fieldText(r))}<small>${esc(r.isJson ? `${fieldsOf(r).length} fields` : typeOf(r))}</small></label>`;
            }).join('')}</details>`;
    }).join('');
    document.querySelectorAll('#fieldGroups [data-partial]').forEach((c) => (c.indeterminate = true));

    renderFilters();
}

$('#selCols').addEventListener('click', (e) => {
    const m = e.target.closest('[data-move]');
    if (m) { const i = +m.dataset.i, j = i + +m.dataset.move; [R.cols[i], R.cols[j]] = [R.cols[j], R.cols[i]]; return changed(); }
    const x = e.target.closest('[data-rm]');
    if (x) { const [gone] = R.cols.splice(+x.dataset.rm, 1); if (same(R.sort?.ref, gone)) R.sort = null; changed(); }
});
/* drag to reorder: the side list (vertical) and the grid header (horizontal) both index R.cols */
let dragFrom = null;
function dropSide(e, el) {   // 'before' | 'after' the hovered item
    const box = el.getBoundingClientRect();
    return el.tagName === 'TH' ? (e.clientX < box.left + box.width / 2 ? 'before' : 'after')
        : (e.clientY < box.top + box.height / 2 ? 'before' : 'after');
}
const clearDrop = () => document.querySelectorAll('.drop-before, .drop-after, .dragging').forEach((x) => x.classList.remove('drop-before', 'drop-after', 'dragging'));
for (const zone of [$('#selCols'), $('#grid')]) {
    zone.addEventListener('dragstart', (e) => {
        const el = e.target.closest('[data-drag]');
        if (!el) return;
        dragFrom = +el.dataset.drag;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(dragFrom));   // Firefox needs data to start a drag
        el.classList.add('dragging');
    });
    zone.addEventListener('dragover', (e) => {
        const el = e.target.closest('[data-drag]');
        if (!el || dragFrom === null) return;
        e.preventDefault();
        document.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
        el.classList.add('drop-' + dropSide(e, el));
    });
    zone.addEventListener('drop', (e) => {
        const el = e.target.closest('[data-drag]');
        if (!el || dragFrom === null) return;
        e.preventDefault();
        // move by identity, not position: the grid can show an older column order than R.cols
        const list = zone.id === 'grid' ? shown : R.cols;
        const moved = list[dragFrom], target = list[+el.dataset.drag];
        if (moved && target && !same(moved, target)) {
            R.cols = R.cols.filter((c) => !same(c, moved));
            const at = R.cols.findIndex((c) => same(c, target));
            if (at >= 0) R.cols.splice(at + (dropSide(e, el) === 'after' ? 1 : 0), 0, moved);
            else R.cols.push(moved);
        }
        dragFrom = null;
        clearDrop();
        changed();
    });
    zone.addEventListener('dragend', () => { dragFrom = null; clearDrop(); });
}

$('#fieldGroups').addEventListener('change', (e) => {
    const r = pick(e.target.dataset.key);
    if (!r) return;
    const fields = r.path ? [] : fieldsOf(r);
    if (fields.length) {   // JSON column: add/remove every field as its own column (never the raw JSON)
        R.cols = R.cols.filter((c) => !(c.col === r.col && (c.via || '') === (r.via || '')));
        if (e.target.checked) R.cols.push(...fields);
        if (R.sort?.ref && !R.cols.some((c) => same(c, R.sort.ref))) R.sort = null;
    } else if (e.target.checked) R.cols.push(r);
    else R.cols = R.cols.filter((c) => !same(c, r));
    changed();
});
// a related table's JSON columns are only sampled when its group is opened
$('#fieldGroups').addEventListener('toggle', (e) => {
    const via = e.target.dataset?.via;
    if (via && e.target.open && !jsonInfo[via]) detectJson(via);
}, true);
$('#fieldSearch').addEventListener('input', renderSide);
$('#clearCols').addEventListener('click', () => { R.cols = []; R.sort = null; changed(); });

/* ================= side panel: filter cards ================= */
const suggest = {};   // key -> [values]; each fetch goes through `run`, so it is logged like any other read

async function loadSuggestions(r) {
    const k = key(r);
    if (suggest[k] || kind(r) === 'date') return;
    suggest[k] = [];
    const e = expr(r);
    const notBlank = kind(r) === 'text' ? ` AND ${e} <> ''` : '';   // '' on a number column would drop real zeros
    const sql = `SELECT DISTINCT ${e} AS v\n${fromSql([r])}\nWHERE ${e} IS NOT NULL${notBlank}\nORDER BY v\nLIMIT 50`;
    const res = await post('run', { sql, format: 'preview' });
    if (!res.ok) return;
    suggest[k] = (await res.json()).rows.map((row) => row[0]);
    const dl = document.getElementById('dl-' + k);
    if (dl) dl.innerHTML = suggest[k].map((v) => `<option value="${esc(v)}">`).join('');
}

function addFilter(r) {
    const k = kind(r);
    // defaults that need a value, so a new card filters nothing until the user fills it in
    R.filters.push({ ref: r, op: k === 'date' ? 'between' : k === 'num' ? 'is' : 'contains', a: '', b: '' });
    editing = R.filters.length - 1;
    loadSuggestions(r);
}

function renderFilters() {
    $('#filterCards').innerHTML = R.filters.map((f, i) => {
        const x = `<button class="x" data-del="${i}" title="Remove filter" aria-label="Remove filter ${esc(label(f.ref))}"><i class="bi bi-x-lg"></i></button>`;
        if (editing !== i) {
            return `<div class="fcard" data-edit="${i}" tabindex="0" role="button">${x}
                <div class="lbl">${esc(label(f.ref))}</div><div class="val">${summary(f)}</div></div>`;
        }
        const k = kind(f.ref);
        const o = opOf(f);
        const type = k === 'date' ? 'date' : k === 'num' ? 'number' : 'text';
        const dl = 'dl-' + key(f.ref);
        const input = (name, v, ph) => `<input class="form-control form-control-sm mt-2" type="${type}" step="any" data-v="${name}" value="${esc(v)}"
            placeholder="${ph}" list="${esc(dl)}" aria-label="${ph}" autocomplete="off">`;
        return `<div class="fcard editing">${x}
            <div class="lbl mb-1">${esc(label(f.ref))}</div>
            <select class="form-select form-select-sm" data-op aria-label="Condition">${
                Object.entries(OPS[k]).map(([id, op]) => `<option value="${id}" ${id === f.op ? 'selected' : ''}>${esc(op.t)}</option>`).join('')}</select>
            ${o.n >= 1 ? input('a', f.a, o.n === 2 ? 'From' : 'Value') : ''}
            ${o.n === 2 ? input('b', f.b, 'To') : ''}
            <datalist id="${esc(dl)}">${(suggest[key(f.ref)] || []).map((v) => `<option value="${esc(v)}">`).join('')}</datalist>
            <div class="text-end mt-2"><button class="btn btn-sm btn-primary" data-done>Done</button></div></div>`;
    }).join('') || '<div class="text-muted small">No filters, showing all rows</div>';
}

function fieldPicker() {
    const f = $('#addFilter').value.trim().toLowerCase();
    const html = fieldGroups().map((g) => {
        const refs = g.refs.filter((r) => !r.isJson && matches(r, g, f));   // filter on a JSON field, not on the raw JSON text
        return refs.length ? `<div class="grp">${esc(g.title)}</div>` + refs.map((r) =>
            `<button data-key="${esc(key(r))}">${r.path ? `<span class="text-muted">${esc(r.col)}</span>` : ''}${esc(r.path ? pathLabel(r.path) : r.col)} <small class="text-muted">${esc(typeOf(r))}</small></button>`).join('') : '';
    }).join('');
    $('#addFilterList').innerHTML = html || '<div class="text-muted small p-2">No matching columns</div>';
    $('#addFilterList').classList.remove('d-none');
}

$('#addFilter').addEventListener('focus', fieldPicker);
$('#addFilter').addEventListener('input', fieldPicker);
$('#addFilter').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $('#addFilterList').classList.add('d-none');
    if (e.key === 'Enter') $('#addFilterList [data-key]')?.click();
});
document.addEventListener('click', (e) => { if (!e.target.closest('#addFilter, #addFilterList')) $('#addFilterList').classList.add('d-none'); });
$('#addFilterList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-key]');
    const r = b && pick(b.dataset.key);
    if (!r) return;
    addFilter(r);
    $('#addFilter').value = '';
    $('#addFilterList').classList.add('d-none');
    changed();
    $('#filterCards .editing input, #filterCards .editing select')?.focus();
});

$('#filterCards').addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { e.stopPropagation(); R.filters.splice(+del.dataset.del, 1); editing = null; return changed(); }
    if (e.target.closest('[data-done]')) { editing = null; return renderSide(); }
    const card = e.target.closest('[data-edit]');
    if (card) { editing = +card.dataset.edit; loadSuggestions(R.filters[editing].ref); renderSide(); }
});
$('#filterCards').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-edit]')) e.target.click();
    if (e.key === 'Enter' && e.target.matches('[data-v]')) { editing = null; renderSide(); }
});
$('#filterCards').addEventListener('change', (e) => {
    if (!e.target.matches('[data-op]')) return;
    R.filters[editing].op = e.target.value;
    changed();
});
$('#filterCards').addEventListener('input', (e) => {
    if (!e.target.dataset.v) return;
    R.filters[editing][e.target.dataset.v] = e.target.value;
    markDirty();
    buildSql();          // no re-render while typing, or the input loses focus
    if ($('#auto').checked) { clearTimeout(timer); timer = setTimeout(() => run('preview'), 600); }
});
$('#match').addEventListener('change', (e) => { R.match = e.target.value; changed(); });

/* ================= manual SQL ================= */
$('#sql').addEventListener('input', () => { manual = true; $('#manualNote').classList.remove('d-none'); markDirty(); });
$('#sql').addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') run('preview'); });
$('#backToBuilder').addEventListener('click', () => { manual = false; $('#manualNote').classList.add('d-none'); changed(); });

/* ================= logs ================= */
let logs = [];
function drawLogs() {
    const f = $('#logFilter').value.toLowerCase();
    $('#logs').innerHTML = '<thead><tr><th>Time</th><th>Who</th><th>Format</th><th>Rows</th><th>Status</th><th>SQL</th><th>IP</th></tr></thead><tbody>'
        + logs.filter((l) => !f || [l.staffName, l.sqlText, l.format].join(' ').toLowerCase().includes(f)).map((l) => `<tr>
            <td>${esc(l.createdAt)}</td><td>${esc(l.staffName)}</td><td>${esc(l.format)}</td>
            <td>${fmt(l.rowCount)}${Number(l.truncated) === 1 ? '+' : ''}</td>
            <td>${l.status === 'ok' ? 'ok' : `<span class="text-danger">${esc(l.errorMsg)}</span>`}</td>
            <td class="sql mono">${esc(l.sqlText)}</td><td>${esc(l.ipAddress)}</td></tr>`).join('') + '</tbody>';
}
let backTo = 'home';
$('#logsBtn').addEventListener('click', async () => {
    backTo = document.body.classList.contains('mode-builder') ? 'builder' : 'home';
    show('logs');
    const res = await post('logs');
    if (!res.ok) return ($('#logs').innerHTML = `<tbody><tr><td class="text-danger">${esc(await errorText(res))}</td></tr></tbody>`);
    logs = (await res.json()).logs;
    drawLogs();
});
$('#logsBack').addEventListener('click', () => (backTo === 'builder' ? show('builder') : openHome()));
$('#logFilter').addEventListener('input', drawLogs);

/* ================= views + saved reports ================= */
function show(view) {
    for (const v of ['home', 'builder', 'logs']) $(`#${v}View`).classList.toggle('d-none', v !== view);
    document.body.classList.toggle('mode-builder', view === 'builder');
}

const current = { id: null };   // the saved report being edited (null = not saved yet)
let dirty = false;
let leaveArmed = false;
function markDirty(v = true) {
    dirty = v;
    $('#crumbReport').textContent = $('#reportName').value.trim() || 'Untitled report';
    leaveArmed = false;
    $('#saveState').innerHTML = v ? '<span class="text-warning-emphasis">● Unsaved changes</span>'
        : current.id ? '<span class="text-success"><i class="bi bi-check2"></i> Saved</span>' : '';
}
/** Unsaved changes: the first click only warns, a second click leaves. No browser dialogs. */
function canLeave() {
    if (!dirty || leaveArmed) return true;
    leaveArmed = true;
    $('#saveState').innerHTML = '<span class="text-danger">Unsaved changes. Click again to leave without saving</span>';
    return false;
}
window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

/** The recipe saved with a report: what the builder needs to come back exactly as it was. Never data. */
const snapshot = () => ({
    v: 1, base: R.base, cols: R.cols, filters: R.filters.map(({ ref, op, a, b }) => ({ ref, op, a, b })),
    sort: R.sort, match: R.match, sql: manual ? $('#sql').value : null,
});

/** Load a saved recipe. Columns/filters whose table or column no longer exists are dropped and reported. */
function applyDef(def) {
    const { db, table } = def.base || {};
    if (!S.schema[db]?.[table]) return `Table ${db}.${table} no longer exists`;
    rels = relationsOf(db, table);
    R.base = { db, table };
    const ok = (r) => !!r && (!r.via || !!rels[r.via]) && colsOf(tableOf(r).db, tableOf(r).table).some(([c]) => c === r.col);
    const cols = (def.cols || []).filter(ok);
    const filters = (def.filters || []).filter((f) => ok(f.ref) && OPS[kind(f.ref)][f.op]).map((f) => ({ ...f, a: f.a ?? '', b: f.b ?? '' }));
    Object.assign(R, { cols, filters, sort: ok(def.sort?.ref) ? def.sort : null, match: def.match === 'OR' ? 'OR' : 'AND' });
    $('#match').value = R.match;
    $('#tableBtn').textContent = table;
    editing = null;
    manual = !!def.sql;
    $('#sql').value = def.sql || '';
    $('#manualNote').classList.toggle('d-none', !manual);
    // sample JSON for the base table and for every related table whose JSON fields this report uses
    resetJson();
    const used = [...cols, ...filters.map((f) => f.ref), R.sort?.ref].filter((r) => r?.path);
    for (const via of new Set([null, ...used.map((r) => r.via)])) detectJson(via);
    const dropped = (def.cols || []).length - cols.length + (def.filters || []).length - filters.length;
    return dropped ? `${dropped} column(s)/filter(s) removed because they no longer exist in the database` : '';
}

function resetBuilder() {
    Object.assign(R, { base: null, cols: [], filters: [], sort: null, match: 'AND' });
    rels = {};
    resetJson();
    manual = false;
    editing = null;
    shown = [];
    $('#sql').value = '';
    $('#manualNote').classList.add('d-none');
    $('#tableBtn').textContent = 'Choose data…';
    $('#grid').innerHTML = '<div class="empty"><i class="bi bi-table fs-1 d-block mb-2"></i>No data selected yet</div>';
    banner('Pick a data source with "Choose data…" above');
}

async function openReport(id) {
    const res = await post('report', { id });
    if (!res.ok) { await openHome(); return banner(esc(await errorText(res)), 'danger'); }
    const { report } = await res.json();
    resetBuilder();
    current.id = report.id;
    $('#reportName').value = report.name;
    show('builder');
    history.replaceState(null, '', `?report=${report.id}`);
    const warn = applyDef(report.definition || {});
    changed();
    markDirty(false);
    if (warn) $('#saveState').innerHTML = `<span class="text-danger"><i class="bi bi-exclamation-triangle"></i> ${esc(warn)}</span>`;
}

function newReport() {
    resetBuilder();
    current.id = null;
    $('#reportName').value = 'New report';
    show('builder');
    history.replaceState(null, '', '?new=1');
    renderSide();
    markDirty(false);
    bootstrap.Dropdown.getOrCreateInstance($('#tableBtn')).show();   // first thing to do: pick data
}

async function save(asNew) {
    if (!R.base) return ($('#saveState').innerHTML = '<span class="text-danger">Choose data before saving</span>');
    let name = $('#reportName').value.trim();
    if (!name) { $('#reportName').focus(); return ($('#saveState').innerHTML = '<span class="text-danger">Name the report first</span>'); }
    if (asNew && current.id) name += ' (copy)';
    const res = await post('report_save', { id: asNew ? '' : (current.id || ''), name, definition: JSON.stringify(snapshot()) });
    if (!res.ok) return ($('#saveState').innerHTML = `<span class="text-danger">${esc(await errorText(res))}</span>`);
    current.id = (await res.json()).id;
    $('#reportName').value = name;
    history.replaceState(null, '', `?report=${current.id}`);
    markDirty(false);
}

let reports = [];
async function openHome() {
    if (!canLeave()) return;
    markDirty(false);
    show('home');
    history.replaceState(null, '', '?');
    const res = await post('reports');
    if (!res.ok) return ($('#reports').innerHTML = `<tbody><tr><td class="text-danger">${esc(await errorText(res))}</td></tr></tbody>`);
    reports = (await res.json()).reports;
    drawReports();
}

function drawReports() {
    const f = $('#reportSearch').value.trim().toLowerCase();
    const rows = reports.filter((r) => !f || [r.name, r.baseTable, r.updatedByName].join(' ').toLowerCase().includes(f));
    $('#reports').innerHTML = reports.length
        ? `<thead><tr><th>Report name</th><th>Data source</th><th>Last modified</th><th>By</th><th></th></tr></thead><tbody>${rows.map((r) => `
            <tr data-open="${r.id}"><td class="rname"><i class="bi bi-file-earmark-bar-graph text-primary"></i> ${esc(r.name)}</td>
            <td class="text-muted">${esc(r.baseTable.split('.').pop())}</td><td class="text-muted">${esc(r.updatedAt)}</td>
            <td class="text-muted">${esc(r.updatedByName || r.createdByName)}</td>
            <td class="text-end"><button class="btn btn-sm btn-link text-muted" data-del-report="${r.id}" aria-label="Delete report ${esc(r.name)}"><i class="bi bi-trash"></i></button></td></tr>`).join('')}</tbody>`
        : '<tbody><tr><td class="empty">No saved reports yet. Click <b>+ New report</b> to start</td></tr></tbody>';
}

$('#reports').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-del-report]');
    if (del) {
        e.stopPropagation();
        if (!del.classList.contains('armed')) {   // two-step delete instead of a confirm() dialog
            del.classList.add('armed', 'btn-danger', 'text-white');
            del.innerHTML = 'Confirm delete';
            return;
        }
        await post('report_delete', { id: del.dataset.delReport });
        reports = reports.filter((r) => String(r.id) !== del.dataset.delReport);
        return drawReports();
    }
    const row = e.target.closest('[data-open]');
    if (row) openReport(row.dataset.open);
});
$('#reportSearch').addEventListener('input', drawReports);
$('#newReport').addEventListener('click', newReport);
$('#homeLink').addEventListener('click', (e) => { e.preventDefault(); openHome(); });
$('#saveBtn').addEventListener('click', () => save(false));
$('#saveAsBtn').addEventListener('click', () => save(true));
$('#reportName').addEventListener('input', () => markDirty());
$('#reportName').addEventListener('keydown', (e) => { if (e.key === 'Enter') save(false); });
document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's' && document.body.classList.contains('mode-builder')) { e.preventDefault(); save(false); }
});

/* ================= start ================= */
document.querySelectorAll('[data-format]').forEach((b) => b.addEventListener('click', () => { buildSql(); run(b.dataset.format); }));
$('#auto').addEventListener('change', () => store('ex_auto', $('#auto').checked));
if (store('ex_auto') === false) $('#auto').checked = false;

(async () => {
    const res = await post('schema');
    if (!res.ok) {   // nothing works without the schema: say why on the page that is visible
        show('home');
        $('#newReport').disabled = true;
        return ($('#reports').innerHTML = `<tbody><tr><td class="text-danger p-3"><i class="bi bi-exclamation-triangle"></i> ${esc(await errorText(res))}</td></tr></tbody>`);
    }
    S = await res.json();
    renderTables();
    const p = new URLSearchParams(location.search);
    if (p.get('report')) openReport(p.get('report'));
    else if (p.has('new')) newReport();
    else openHome();
})();
