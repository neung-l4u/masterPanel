<?php
session_start();
require_once __DIR__ . '/../models/export.php';
if (!ex_allowed()) {   // IT only, same rule as the sideBar link
    header('Location: ../../../index.php');
    exit;
}
$staffName = $_SESSION['nickName'] ?? $_SESSION['name'] ?? '';
?>
<!doctype html>
<html lang="en">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link href="../../../assets/libs/bootstrap-5.3.3-dist/css/bootstrap.min.css" rel="stylesheet">
    <link rel="stylesheet" href="../../../assets/libs/bootstrap-5.3.3-dist/bootstrap-icons-1.11.3/font/bootstrap-icons.min.css">
    <title>Data Export</title>
    <style>
        body { background:#f3f4f6; font-size:.9rem; display:flex; flex-direction:column; min-height:100vh; }
        #builderView, #logsView, #homeView { flex:1; }   /* pushes the footer to the bottom */
        body:not(.mode-builder) .b-only { display:none !important; }   /* builder-only controls in the top bar */
        #reportName { border-color:transparent; background:transparent; }
        #reportName:hover, #reportName:focus { border-color:#ced4da; background:#fff; }
        #reports td, #reports th { white-space:nowrap; }
        #reports .rname { font-weight:600; }
        #reports tbody tr { cursor:pointer; }
        .mono { font-family: ui-monospace, Menlo, Consolas, monospace; font-size:.82rem; }
        .topbar { background:#fff; border-bottom:1px solid #e3e5e8; padding:.6rem 1rem; }
        .shell { display:flex; gap:1rem; padding:1rem; align-items:flex-start; }
        .side { width:320px; flex:none; background:#fff; border:1px solid #e3e5e8; border-radius:8px; }
        .side .nav-link { font-size:.88rem; padding:.6rem 1rem; }
        .side-body { padding:.75rem; max-height:calc(100vh - 340px); overflow:auto; }
        .breadcrumb { font-size:.9rem; }
        .crumbbar { padding:.5rem 1rem 0; min-height:2.6rem; }
        .crumbbar + .topbar { margin:.5rem 1rem 0; border:1px solid #e3e5e8; border-radius:8px; }
        /* shared footer.php is AdminLTE/Bootstrap 4 markup */
        .main-footer { background:#fff; border-top:1px solid #e3e5e8; padding:.6rem 1rem; }
        .main-footer a { text-decoration:none; }
        .main-footer .float-right { float:right; }
        .breadcrumb a { text-decoration:none; }

        /* drag to reorder (columns list + grid headers) */
        [data-drag] { cursor:grab; }
        [data-drag].dragging { opacity:.4; }
        .sel-col.drop-before { box-shadow:inset 0 3px 0 #0d6efd; }
        .sel-col.drop-after { box-shadow:inset 0 -3px 0 #0d6efd; }
        .grid th.drop-before { box-shadow:inset 3px 0 0 #0d6efd; }
        .grid th.drop-after { box-shadow:inset -3px 0 0 #0d6efd; }
        .sel-col .grip { color:#adb5bd; }
        .main { flex:1; min-width:0; }
        @media (max-width: 900px) { .shell { flex-direction:column; } .side { width:100%; } }

        /* table picker */
        #tablePicker .dropdown-menu { width:360px; max-height:60vh; overflow:auto; }
        #tablePicker .dropdown-item small { color:#6c757d; }

        /* columns tab */
        .sel-col { display:flex; align-items:center; gap:.25rem; padding:.3rem .4rem; border:1px solid #e3e5e8; border-radius:6px; margin-bottom:.3rem; background:#fafbfc; }
        .sel-col .name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .sel-col button { border:0; background:none; padding:0 .2rem; color:#6c757d; }
        .sel-col button:hover { color:#212529; }
        .group summary { font-weight:600; font-size:.82rem; color:#495057; padding:.35rem 0; cursor:pointer; }
        .group summary small { font-weight:400; color:#868e96; }
        .field { display:flex; align-items:center; gap:.4rem; padding:.15rem .25rem .15rem 1rem; border-radius:4px; cursor:pointer; }
        .field:hover { background:#f1f3f5; }
        .field small { color:#adb5bd; margin-left:auto; }
        .field.jf { padding-left:2.2rem; font-size:.84rem; }   /* field inside a JSON column */
        .field .badge { font-size:.65rem; }

        /* filter cards */
        .fcard { border:1px solid #d7dbe0; border-radius:8px; padding:.5rem .65rem; margin-bottom:.5rem; background:#fff; cursor:pointer; position:relative; }
        .fcard:hover { border-color:#0d6efd; }
        .fcard .lbl { font-size:.78rem; color:#6c757d; }
        .fcard .val { font-weight:500; }
        .fcard .x { position:absolute; top:.3rem; right:.4rem; border:0; background:none; color:#adb5bd; }
        .fcard .x:hover { color:#dc3545; }
        .fcard.editing { border-color:#0d6efd; box-shadow:0 0 0 3px rgba(13,110,253,.12); cursor:default; }
        .picker-list { max-height:260px; overflow:auto; border:1px solid #e3e5e8; border-radius:6px; margin-top:.25rem; background:#fff; }
        .picker-list button { display:block; width:100%; text-align:left; border:0; background:none; padding:.3rem .6rem; font-size:.85rem; }
        .picker-list button:hover, .picker-list button:focus { background:#e7f1ff; }
        .picker-list .grp { font-size:.75rem; color:#868e96; padding:.3rem .6rem 0; }

        /* result grid */
        .banner { background:#fff; border:1px solid #e3e5e8; border-bottom:0; border-radius:8px 8px 0 0; padding:.5rem .75rem; font-size:.85rem; }
        .grid { max-height:calc(100vh - 400px); overflow:auto; background:#fff; border:1px solid #e3e5e8; border-radius:0 0 8px 8px; }
        .grid table { margin:0; font-size:.82rem; }
        .grid th { position:sticky; top:0; z-index:1; background:#f8f9fa; white-space:nowrap; font-weight:600; }
        .grid th .dropdown-toggle { border:0; background:none; padding:0 .2rem; color:#868e96; }
        .grid th .dropdown-toggle::after { display:none; }
        .grid td { white-space:nowrap; max-width:26rem; overflow:hidden; text-overflow:ellipsis; }
        .grid td.rn { color:#adb5bd; width:1%; text-align:right; }
        .empty { padding:4rem 1rem; text-align:center; color:#6c757d; }
        .logs td.sql { white-space:pre-wrap; max-width:40rem; }
    </style>
</head>
<body>
<nav class="navbar bg-white border-bottom shadow-sm py-1">
    <div class="container-fluid">
        <a class="navbar-brand py-0" href="../../../main.php"><img src="../../../assets/img/Logo-Local-For-You.png" alt="Local For You" style="height:52px;width:auto"></a>
        <span class="d-flex align-items-center gap-3 ms-auto">
            <span class="text-secondary small d-none d-sm-inline"><?= htmlspecialchars($staffName) ?></span>
            <a class="btn btn-light border-0 text-body rounded-circle d-inline-flex align-items-center justify-content-center" style="width:2.25rem;height:2.25rem"
               href="../../../main.php" title="Back to Master Panel" aria-label="Back to Master Panel"><i class="bi bi-arrow-left fs-5"></i></a>
        </span>
    </div>
</nav>

<!-- row 1: where am I -->
<div class="crumbbar d-flex align-items-center gap-2">
    <nav aria-label="breadcrumb">
        <ol class="breadcrumb mb-0 align-items-center">
            <li class="breadcrumb-item"><a href="../../../main.php"><i class="bi bi-house-fill"></i> Home</a></li>
            <li class="breadcrumb-item"><a href="?" id="homeLink"><i class="bi bi-database-down"></i> Data Export</a></li>
            <li class="breadcrumb-item active b-only" aria-current="page" id="crumbReport">New report</li>
        </ol>
    </nav>
    <button class="btn btn-sm btn-link text-muted ms-auto" id="logsBtn"><i class="bi bi-clock-history"></i> Export history</button>
</div>

<!-- row 2: what I'm doing (report builder only) -->
<div class="topbar b-only d-flex align-items-center gap-2 flex-wrap">
    <div class="d-flex align-items-center gap-2">
        <input id="reportName" class="form-control form-control-sm fw-semibold" style="width:16rem" value="New report" aria-label="Report name" title="Click to rename the report">
        <div class="btn-group">
            <button class="btn btn-sm btn-primary" id="saveBtn"><i class="bi bi-floppy"></i> Save</button>
            <button class="btn btn-sm btn-primary dropdown-toggle dropdown-toggle-split" data-bs-toggle="dropdown" aria-label="Save options"></button>
            <ul class="dropdown-menu">
                <li><button class="dropdown-item" id="saveAsBtn"><i class="bi bi-files"></i> Save as new report</button></li>
            </ul>
        </div>
        <span class="small" id="saveState"></span>
    </div>
    <span class="vr mx-1"></span>
    <span class="text-muted small">Data source</span>
    <div class="dropdown" id="tablePicker">
        <button class="btn btn-sm btn-dark dropdown-toggle" data-bs-toggle="dropdown" data-bs-auto-close="outside" id="tableBtn">Choose data…</button>
        <div class="dropdown-menu p-2 shadow">
            <input class="form-control form-control-sm mb-2" id="tableSearch" placeholder="Search tables" aria-label="Search tables">
            <div id="tableList"></div>
        </div>
    </div>
    <div class="ms-auto d-flex align-items-center gap-2 flex-wrap">
        <div class="form-check form-switch m-0" title="Turn off for large data, then press Run manually">
            <input class="form-check-input" type="checkbox" id="auto" checked>
            <label class="form-check-label small" for="auto">Auto-update preview</label>
        </div>
        <button class="btn btn-sm btn-outline-dark" data-format="preview"><i class="bi bi-play-fill"></i> Run</button>
        <button class="btn btn-sm btn-success" data-format="xlsx"><i class="bi bi-file-earmark-excel"></i> Excel</button>
        <button class="btn btn-sm btn-outline-secondary" data-format="csv">CSV</button>
        <button class="btn btn-sm btn-outline-danger" data-format="pdf">PDF</button>
    </div>
</div>

<div class="p-3 d-none" id="homeView">
    <div class="d-flex align-items-center gap-2 mb-3 flex-wrap">
        <h1 class="h5 m-0">Saved reports</h1>
        <input id="reportSearch" class="form-control form-control-sm ms-auto" style="max-width:280px" placeholder="Search reports" aria-label="Search reports">
        <button class="btn btn-sm btn-primary" id="newReport"><i class="bi bi-plus-lg"></i> New report</button>
    </div>
    <div class="grid" style="border-radius:8px"><table class="table table-sm table-hover align-middle mb-0" id="reports"></table></div>
</div>

<div class="shell d-none" id="builderView">
    <aside class="side">
        <ul class="nav nav-tabs px-2 pt-2">
            <li class="nav-item"><button class="nav-link active" data-bs-toggle="tab" data-bs-target="#tabCols"><i class="bi bi-layout-three-columns"></i> Columns <span class="badge text-bg-light" id="colCount"></span></button></li>
            <li class="nav-item"><button class="nav-link" data-bs-toggle="tab" data-bs-target="#tabFilters"><i class="bi bi-funnel"></i> Filters <span class="badge text-bg-primary" id="filterCount"></span></button></li>
        </ul>
        <div class="tab-content side-body">
            <div class="tab-pane fade show active" id="tabCols">
                <div id="colsEmpty" class="text-muted small">Choose data from the button above first</div>
                <div id="colsBody" class="d-none">
                    <div class="d-flex justify-content-between align-items-center mb-1">
                        <span class="small text-muted">Selected (column order in the file)</span>
                        <button class="btn btn-sm btn-link p-0" id="clearCols">Clear all</button>
                    </div>
                    <div id="selCols"></div>
                    <hr>
                    <input class="form-control form-control-sm mb-2" id="fieldSearch" placeholder="Search columns to add" aria-label="Search columns">
                    <div id="fieldGroups"></div>
                </div>
            </div>
            <div class="tab-pane fade" id="tabFilters">
                <div id="filtersEmpty" class="text-muted small">Choose data from the button above first</div>
                <div id="filtersBody" class="d-none">
                    <div class="position-relative mb-2">
                        <input class="form-control form-control-sm" id="addFilter" placeholder="+ Add filter (type a column name)" aria-label="Add filter" autocomplete="off">
                        <div class="picker-list d-none position-absolute w-100 shadow-sm" style="z-index:5" id="addFilterList"></div>
                    </div>
                    <div class="d-flex justify-content-between small text-muted mb-1">
                        <span>Rows must match
                            <select id="match" class="form-select form-select-sm d-inline-block w-auto py-0" aria-label="All or any filters">
                                <option value="AND">all filters</option><option value="OR">any filter</option>
                            </select></span>
                    </div>
                    <div id="filterCards"></div>
                </div>
            </div>
        </div>
    </aside>

    <main class="main">
        <div class="banner d-flex align-items-center gap-2" id="banner"><span class="text-muted">Pick a data source with "Choose data…" above</span></div>
        <div class="grid" id="grid"><div class="empty"><i class="bi bi-table fs-1 d-block mb-2"></i>No data selected yet</div></div>
        <details class="mt-2" id="sqlBox">
            <summary class="small text-muted">SQL (advanced, editable)</summary>
            <div id="manualNote" class="alert alert-warning py-1 px-2 small mt-2 d-none">Using hand-edited SQL. The builder on the left has no effect.
                <button class="btn btn-sm btn-link p-0 align-baseline" id="backToBuilder">Back to the builder</button></div>
            <textarea id="sql" class="form-control mono mt-2" rows="6" spellcheck="false" aria-label="SQL"></textarea>
            <div class="form-text">SELECT only · 10 s time limit · Excel/CSV up to 20,000 rows · PDF up to 500 rows · Ctrl+Enter = Run</div>
        </details>
    </main>
</div>

<div class="p-3 d-none" id="logsView">
    <div class="d-flex align-items-center gap-2 mb-2">
        <button class="btn btn-sm btn-outline-secondary" id="logsBack"><i class="bi bi-arrow-left"></i> Back</button>
        <span class="fw-semibold">Export history (latest 300)</span>
        <input id="logFilter" class="form-control form-control-sm ms-auto" style="max-width:320px" placeholder="Filter by name / SQL / format">
    </div>
    <div class="grid logs" style="border-radius:8px"><table class="table table-sm table-striped" id="logs"></table></div>
</div>

<?php include __DIR__ . '/../../../footer.php'; ?>

<script src="../../../assets/libs/bootstrap-5.3.3-dist/js/bootstrap.bundle.min.js"></script>
<script src="../controllers/index.js"></script>
</body>
</html>
