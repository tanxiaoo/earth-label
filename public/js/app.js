import { state, setState } from './state.js';
import * as api from './api.js';
import { initMap, navigateToPlot, setMapLayer, switchBasemap, toggleSplitView,
         updateEsriYear, updateSentinel2Year, updatePlanetParams,
         highlightSubPoint, refreshSubPoint, gridCoverSizeM, pixelCoverSizeM,
         registerSubPointClickHandler, redrawPlotOverlays,
         openFinalMap, closeFinalMap, isFinalMapOpen,
         setFinalBasemap, finalImageSource } from './map.js';
import { isReviewProject, isResolvedResult, matchesReviewFilter, reviewBadgeHtml,
         renderReviewChrome, renderCompareCard,
         openCreateReviewModal, closeCreateReviewModal, compareReviewSources,
         submitCreateReview, onReviewSourceChange,
         openReviewSettings, closeReviewSettings, saveReviewSettings as _saveReviewSettings } from './review.js';
import { renderClassButtons, openClassEditor, closeClassEditor, saveClassSchema,
         saveSchemaAsPreset, addEditorClass, applyEditorPreset, exportClassSchema,
         importClassSchema, renderSchemaPreview } from './classes.js';
import { showClassDescription, closeClassDescription,
         showCanopyInfo, closeCanopyInfo } from './class-descriptions.js';
import { renderAnnotationInputs, readAnnotationInputs, clearAnnotationInputs,
         openAnnotationFieldsEditor, closeAnnotationFieldsEditor,
         addAnnotationField, saveAnnotationFields } from './annotation-fields.js';
import { exportCSV, exportGeoJSON, exportProjectFile, changeExportDir } from './export.js';
import { initPanelResizers, toggleSidebar } from './resizers.js';
import { initNdviPanel, openNdviPanel, closeNdviPanel, toggleNdviPanel,
         renderForCurrentPlot as renderNdviForCurrentPlot,
         fetchNdvi, refreshNdvi, saveNdviGuide, resetNdviGuide,
         toggleNdviGuide, onNdviYearChange, toggleSeasonBand } from './ndvi-panel.js';

// ── tiny helpers ──────────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const show = (id) => $(id).classList.remove('hidden');
const hide = (id) => $(id).classList.add('hidden');
const errMsg = (id, msg) => { const el=$(id); el.textContent=msg||''; el.classList.toggle('hidden',!msg); };

// ── Preset dropdown population ────────────────────────────────────────────
function populatePresetSelect(selectId, presets) {
  const sel = $(selectId);
  sel.innerHTML = '';
  presets.forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    sel.appendChild(opt);
  });
}

function setKeyBadge(id, isSet) {
  const el = $(id);
  if (!el) return;
  el.textContent = isSet ? 'SET' : 'NOT SET';
  el.className = `key-status ${isSet ? 'set' : 'unset'}`;
}

// ── Boot ──────────────────────────────────────────────────────────────────
async function init() {
  initPanelResizers();
  initMap();
  registerSubPointClickHandler(selectSubPoint);
  setupDropZone();

  // Hydrate GE zoom slider from saved value
  const slider = $('geRangeSlider');
  if (slider) {
    slider.value = state.geRange;
    const lbl = $('geRangeLabel');
    if (lbl) lbl.textContent = `${state.geRange} m`;
  }

  try {
    const presets = await api.listPresets();
    setState({ presets });
    populatePresetSelect('presetSelect', presets);
    populatePresetSelect('editorPresetSelect', presets);
  } catch (e) { console.warn('Could not load presets', e); }

  try {
    const status = await api.getKeyStatus();
    setKeyBadge('planetKeyStatus', status.planet);
    setKeyBadge('shIdStatus',      status.sentinel_hub_id);
    setKeyBadge('shSecretStatus',  status.sentinel_hub_sec);
  } catch (_) {}

  initNdviPanel();
  _syncRefToggle();
  _syncThemeBtn();

  try {
    const projects = await api.listProjects();
    if (projects.length === 0) { show('welcomeOverlay'); return; }
    const lastId = localStorage.getItem('lastProjectId');
    const target = projects.find(p => p.id === lastId);
    if (target) await loadProject(target.id);
    else showProjectListView();
  } catch (e) {
    console.error('Init failed', e);
    show('welcomeOverlay');
  }
}

// ── Project list view ─────────────────────────────────────────────────────
export function showProjectListView() {
  _stopTimer();
  const td = $('timerDisplay');
  if (td) td.textContent = '0:00';
  $('sidebar-projects-view').style.display = 'flex';
  $('sidebar-plots-view').style.display    = 'none';
  refreshProjectList();
}

async function refreshProjectList() {
  let projects = [];
  try { projects = await api.listProjects(); } catch (_) {}
  if (state.projectSort === 'name') projects.sort((a,b) => a.name.localeCompare(b.name));

  const c = $('projectListContainer');
  c.innerHTML = '';
  if (!projects.length) {
    c.innerHTML = '<div style="padding:20px;text-align:center;color:var(--text-dim);font-size:13px;">No projects yet.</div>';
    return;
  }
  projects.forEach(p => {
    const pct = p.plotCount ? Math.round(p.completedCount / p.plotCount * 100) : 0;
    const div = document.createElement('div');
    div.className = 'plot-item';
    div.onclick = () => loadProject(p.id);
    div.innerHTML = `
      <div class="plot-info">
        <div class="plot-id" style="font-size:14px;font-family:'DM Sans',sans-serif;">${p.name}${p.type === 'review' ? ' <span class="rv-project-badge">REVIEW</span>' : ''}</div>
        <div class="plot-label">${p.completedCount} / ${p.plotCount} plots · ${pct}%</div>
      </div>
      <div style="width:48px;height:4px;background:var(--surface-2);border-radius:2px;overflow:hidden;">
        <div style="width:${pct}%;height:100%;background:var(--success);"></div>
      </div>`;
    c.appendChild(div);
  });
}

export function setProjectSort(type) {
  setState({ projectSort: type });
  $('sort-recent').classList.toggle('active', type === 'recent');
  $('sort-name').classList.toggle('active',   type === 'name');
  refreshProjectList();
}

// ── Load project ──────────────────────────────────────────────────────────
async function loadProject(id) {
  let proj;
  try { proj = await api.loadProject(id); }
  catch (e) { alert(`Could not load project: ${e.message}`); return; }

  // Backward compat: projects saved before annotationFields existed have no
  // such key. Default to a single text field named `notes` so the UI keeps
  // showing the legacy "Notes" textarea with the same data.
  if (!Array.isArray(proj.annotationFields) || proj.annotationFields.length === 0) {
    proj.annotationFields = [{ key: 'notes', label: 'Notes', type: 'text' }];
  }

  const plots = proj.plots.map(p => {
    const r = proj.results?.[p.id] || {};
    // Legacy result.notes (no annotations object) maps to annotations.notes.
    const annotations = r.annotations ?? (r.notes != null ? { notes: r.notes } : {});
    return { ...p,
      resultCode:  r.code  ?? null, resultLabel: r.label ?? null,
      confidence:  r.confidence ?? null,
      annotations,
      completed:   isResolvedResult(p.id, r, proj.type === 'review' ? proj.review : null),
    };
  });

  // Load UA settings from project (with safe fallbacks for old projects)
  setState({
    project: proj, plots, currentIndex:-1,
    selectedClass:null, selectedConfidence:null, isFirstPlotLoad:true,
    selectedSubPointIdx: null, subPointResults: {},
    // UA settings from project file
    assessmentMode:       proj.assessmentMode       || 'point',
    plotSizeM:            proj.plotSizeM            || 30,
    pointBoxSizeM:        proj.pointBoxSizeM ?? 30,
    subPointGrid:         proj.subPointGrid         || '5x5',
    pixelInnerSizeM:      proj.pixelInnerSizeM      ?? 0,
    pixelGridLines:       proj.pixelGridLines       ?? false,
    cellGrid:             proj.cellGrid             || '3x3',
    gridInnerSizeM:       proj.gridInnerSizeM       ?? 0,
    aggregationRule:      proj.aggregationRule      || 'majority',
    aggregationThreshold: proj.aggregationThreshold || 0.5,
    review:               proj.type === 'review' ? proj.review : null,
  });

  // Restore sub-point (pixel mode) / cell (grid mode) results from saved data
  setState({ subPointResults: _rebuildUnitResults() });

  // Reviews: A on the left map, B on the right — always split. Pending/Done
  // tabs don't exist there, and review-only tabs never carry into a normal
  // project. The Final window belongs to one review plot at a time.
  const isReview = proj.type === 'review';
  closeFinalMap();
  if (isReview) {
    setState({ currentFilter: 'disagree' });
    if (!state.isSplitMode) toggleSplitView();
  } else if (['disagree', 'partial'].includes(state.currentFilter)) {
    setState({ currentFilter: 'all' });
  }
  _syncFilterTabs();
  renderReviewChrome();

  localStorage.setItem('lastProjectId', id);
  $('activeProjectName').textContent = proj.name;
  $('sidebar-projects-view').style.display = 'none';
  $('sidebar-plots-view').style.display    = 'flex';

  _updateUABadge();
  renderClassButtons();
  renderPlotList();
  updateProgress();
  renderAnnotationInputs(null);
  document.querySelectorAll('.conf-btn').forEach(b => b.classList.remove('selected'));
  hide('welcomeOverlay');

  if (plots.length && isReview) {
    // Start on the first unresolved plot of the opening (Disagree) tab.
    const inTab = _sortedPlots().filter(_inCurrentFilter);
    const first = inTab.find(p => !p.completed) || inTab[0];
    goToPlot(first ? first.idx : 0);
  } else if (plots.length) {
    const first = plots.findIndex(p => !p.completed);
    goToPlot(first >= 0 ? first : 0);
  } else {
    $('molcaRef').innerHTML = '<span class="ref-line">Reference: <span>–</span></span>';
    $('plotCounter').textContent = '–';
    $('btn-ge').disabled = true;
  }
}

// Update the UA mode badge in the sidebar
function _updateUABadge() {
  const el = $('uaModeBadge');
  if (!el) return;
  if (state.assessmentMode === 'pixel') {
    const inner = Number(state.pixelInnerSizeM) || 0;
    const core  = (inner > 0 && inner < state.plotSizeM) ? ` · ${inner}m core` : '';
    el.textContent = `Pixel ${state.plotSizeM}m · ${state.subPointGrid}${core}`;
  } else if (state.assessmentMode === 'grid') {
    const inner = Number(state.gridInnerSizeM) || 0;
    const core  = (inner > 0 && inner < state.plotSizeM) ? ` · ${inner}m core` : '';
    el.textContent = `Grid ${state.plotSizeM}m · ${state.cellGrid} cells${core}`;
  } else {
    el.textContent = 'Point';
  }
  el.style.display = 'inline-block';
}

// ── Create project modal ──────────────────────────────────────────────────
let _previewClasses = [];

export function openCreateProjectModal() {
  hide('welcomeOverlay');
  $('newProjectName').value = '';
  $('newProjectFile').value = '';
  $('dropZoneLabel').textContent = 'Click to select or drag & drop';
  $('schemaPreview').innerHTML = '';
  errMsg('createError', '');
  _previewClasses = [];
  if (state.presets.length) {
    const def = state.presets.find(p => p.id === 'molca') || state.presets[0];
    $('presetSelect').value = def.id;
    onPresetChange();
  }
  // Reset modal UA controls
  const ptRadio = document.getElementById('createAssessModePoint');
  if (ptRadio) ptRadio.checked = true;
  _toggleCreateUAFields('point');
  $('createPlotSizeM').value   = '30';
  $('createPointBoxSizeM').value = '30';
  _setGridSelectControls('createSubGrid',  'createSubGridCustomN',  '5x5');
  _setGridSelectControls('createCellGrid', 'createCellGridCustomN', '3x3');
  $('createPixelInnerSizeM').value = '0';
  $('createPixelGridLines').checked = false;
  $('createGridInnerSizeM').value = '0';
  $('createAggRule').value     = 'majority';
  $('createAggThreshold').value = '50';
  show('createProjectModal');
}

export function closeCreateProjectModal() {
  hide('createProjectModal');
  if (!state.project && !state.plots.length) show('welcomeOverlay');
}

export function onCreateAssessModeChange() {
  const mode = document.querySelector('input[name="createAssessMode"]:checked')?.value || 'point';
  _toggleCreateUAFields(mode);
}

function _toggleCreateUAFields(mode) {
  _toggleUAFieldContainers(mode, 'createUAFields', 'createPointFields',
                           'createSubGridWrap', 'createCellGridWrap',
                           'createGridInnerWrap', 'createPixelInnerWrap');
}

// Shared show/hide logic for the create + settings modals. The UA container
// serves both pixel and grid modes; inside it the sub-point grid selector +
// sub-point buffer are pixel-only and the cell grid / inner-size fields are
// grid-only.
function _toggleUAFieldContainers(mode, uaId, pointId, subGridId, cellGridId, innerId, pixelInnerId) {
  const isMulti = mode === 'pixel' || mode === 'grid';
  const ua = $(uaId);
  if (ua) ua.style.display = isMulti ? 'block' : 'none';
  const pt = $(pointId);
  if (pt) pt.style.display = mode === 'point' ? 'block' : 'none';
  const sp = $(subGridId);
  if (sp) sp.style.display = mode === 'pixel' ? 'block' : 'none';
  const cg = $(cellGridId);
  if (cg) cg.style.display = mode === 'grid' ? 'block' : 'none';
  const gi = $(innerId);
  if (gi) gi.style.display = mode === 'grid' ? 'block' : 'none';
  const pi = $(pixelInnerId);
  if (pi) pi.style.display = mode === 'pixel' ? 'block' : 'none';
}

export async function onPresetChange() {
  const id = $('presetSelect').value;
  if (!id || id === 'custom') { _previewClasses = []; renderSchemaPreview([]); return; }
  try {
    const preset = await api.getPreset(id);
    _previewClasses = preset.classes;
    renderSchemaPreview(preset.classes);
  } catch (_) {}
}

export async function createNewProject() {
  const name = $('newProjectName').value.trim();
  if (!name) { errMsg('createError', 'Enter a project name'); return; }
  const file = $('newProjectFile').files[0];
  errMsg('createError', '');

  const mode     = document.querySelector('input[name="createAssessMode"]:checked')?.value || 'point';
  const sizeM    = parseFloat($('createPlotSizeM').value) || 30;
  const boxM     = _parsePointBoxSize($('createPointBoxSizeM').value);
  const grid     = _readGridSelect('createSubGrid', 'createSubGridCustomN', '5x5');
  const pixInner = _parseGridInnerSize($('createPixelInnerSizeM').value, sizeM);
  const pixLines = !!$('createPixelGridLines').checked;
  const cellGrid = _readGridSelect('createCellGrid', 'createCellGridCustomN');
  const innerM   = _parseGridInnerSize($('createGridInnerSizeM').value, sizeM);
  const aggRule  = $('createAggRule').value || 'majority';
  const aggPct   = parseFloat($('createAggThreshold').value) / 100 || 0.5;

  const uaSettings = {
    assessmentMode:       mode,
    plotSizeM:            sizeM,
    pointBoxSizeM:        boxM,
    subPointGrid:         grid,
    pixelInnerSizeM:      pixInner,
    pixelGridLines:       pixLines,
    cellGrid:             cellGrid,
    gridInnerSizeM:       innerM,
    aggregationRule:      aggRule,
    aggregationThreshold: aggPct,
  };

  try {
    const { id } = await api.createProject(name, _previewClasses, file || null, uaSettings);
    hide('createProjectModal');
    await loadProject(id);
  } catch (e) { errMsg('createError', e.message); }
}

// ── Delete project ────────────────────────────────────────────────────────
export async function deleteCurrentProject() {
  if (!state.project) return;
  if (!confirm(`Delete "${state.project.name}"? This cannot be undone.`)) return;
  await api.deleteProject(state.project.id);
  localStorage.removeItem('lastProjectId');
  setState({ project:null, plots:[], currentIndex:-1 });
  const projects = await api.listProjects();
  showProjectListView();
  if (!projects.length) show('welcomeOverlay');
}

// ── Import/export project ─────────────────────────────────────────────────
export function importProjectFile() { $('importProjectInput').click(); }

export async function onImportProjectFile(event) {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const { id } = await api.importProject(file);
    hide('welcomeOverlay');
    await loadProject(id);
  } catch (e) { alert(`Import failed: ${e.message}`); }
  event.target.value = '';
}

// ── Project settings modal ────────────────────────────────────────────────
export function openProjectSettings() {
  if (!state.project) return;
  if (isReviewProject()) { openReviewSettings(); return; }
  $('settingsAssessMode').value    = state.assessmentMode;
  _toggleSettingsUAFields(state.assessmentMode);
  $('settingsPlotSizeM').value     = state.plotSizeM;
  $('settingsPointBoxSizeM').value = state.pointBoxSizeM ?? 30;
  _setGridSelectControls('settingsSubGrid',  'settingsSubGridCustomN',  state.subPointGrid || '5x5');
  _setGridSelectControls('settingsCellGrid', 'settingsCellGridCustomN', state.cellGrid || '3x3');
  $('settingsPixelInnerSizeM').value = state.pixelInnerSizeM ?? 0;
  $('settingsPixelGridLines').checked = !!state.pixelGridLines;
  $('settingsGridInnerSizeM').value = state.gridInnerSizeM ?? 0;
  $('settingsAggRule').value       = state.aggregationRule;
  $('settingsAggThreshold').value  = Math.round(state.aggregationThreshold * 100);
  errMsg('projectSettingsMsg', '');
  show('projectSettingsModal');
}

export function closeProjectSettings() { hide('projectSettingsModal'); }

export function onSettingsAssessModeChange() {
  _toggleSettingsUAFields($('settingsAssessMode').value);
}

function _toggleSettingsUAFields(mode) {
  _toggleUAFieldContainers(mode, 'settingsUAFields', 'settingsPointFields',
                           'settingsSubGridWrap', 'settingsCellGridWrap',
                           'settingsGridInnerWrap', 'settingsPixelInnerWrap');
}

// Clamp point-mode box size to allowed steps {0, 10, 20, 30, 50}.
function _parsePointBoxSize(v) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const allowed = [10, 20, 30, 50];
  let best = allowed[0], bestDiff = Infinity;
  for (const a of allowed) {
    const d = Math.abs(a - n);
    if (d < bestDiff) { best = a; bestDiff = d; }
  }
  return best;
}

// Grid-mode inner box size: 0 = cells cover the full UA square. Anything
// non-positive, non-numeric, or >= the UA size collapses to 0 (full pixel).
function _parseGridInnerSize(v, plotSizeM) {
  const n = parseFloat(v);
  if (!Number.isFinite(n) || n <= 0 || n >= plotSizeM) return 0;
  return n;
}

// ── Cell-grid select + custom N×N input (create & settings modals) ────────
const GRID_PRESETS = ['2x2', '3x3', '4x4', '5x5'];

function _clampCellN(v) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return 3;
  return Math.max(2, Math.min(20, n));
}

// Read the effective "NxN" value from a grid select + its custom input.
function _readGridSelect(selectId, customId, fallback = '3x3') {
  const sel = $(selectId)?.value || fallback;
  if (sel !== 'custom') return sel;
  const n = _clampCellN($(customId)?.value);
  return `${n}x${n}`;
}

// Reflect a stored "NxN" value into the select + custom input pair.
function _setGridSelectControls(selectId, customId, value) {
  const sel = $(selectId), custom = $(customId);
  if (!sel || !custom) return;
  if (GRID_PRESETS.includes(value)) {
    sel.value = value;
    custom.style.display = 'none';
  } else {
    sel.value = 'custom';
    custom.value = parseInt(value) || 8;
    custom.style.display = 'block';
  }
}

function _toggleGridSelectCustom(selectId, customId) {
  const custom = $(customId);
  if (custom) custom.style.display = $(selectId)?.value === 'custom' ? 'block' : 'none';
}

export function onCreateCellGridChange()   { _toggleGridSelectCustom('createCellGrid',   'createCellGridCustomN'); }
export function onSettingsCellGridChange() { _toggleGridSelectCustom('settingsCellGrid', 'settingsCellGridCustomN'); }
export function onCreateSubGridChange()    { _toggleGridSelectCustom('createSubGrid',    'createSubGridCustomN'); }
export function onSettingsSubGridChange()  { _toggleGridSelectCustom('settingsSubGrid',  'settingsSubGridCustomN'); }

export async function saveProjectSettings() {
  if (!state.project) return;
  const mode     = $('settingsAssessMode').value;
  const sizeM    = parseFloat($('settingsPlotSizeM').value) || 30;
  const boxM     = _parsePointBoxSize($('settingsPointBoxSizeM').value);
  const grid     = _readGridSelect('settingsSubGrid', 'settingsSubGridCustomN', '5x5');
  const pixInner = _parseGridInnerSize($('settingsPixelInnerSizeM').value, sizeM);
  const pixLines = !!$('settingsPixelGridLines').checked;
  const cellGrid = _readGridSelect('settingsCellGrid', 'settingsCellGridCustomN');
  const innerM   = _parseGridInnerSize($('settingsGridInnerSizeM').value, sizeM);
  const aggRule  = $('settingsAggRule').value || 'majority';
  const aggPct   = parseFloat($('settingsAggThreshold').value) / 100 || 0.5;

  const uaSettings = {
    assessmentMode: mode, plotSizeM: sizeM, pointBoxSizeM: boxM,
    subPointGrid: grid, pixelInnerSizeM: pixInner, pixelGridLines: pixLines,
    cellGrid, gridInnerSizeM: innerM,
    aggregationRule: aggRule, aggregationThreshold: aggPct,
  };

  // A change of mode or grid geometry invalidates in-progress (unsubmitted)
  // sub-point/cell labels — they were made against a different layout.
  const geometryChanged =
    mode     !== state.assessmentMode ||
    sizeM    !== state.plotSizeM      ||
    grid     !== state.subPointGrid   ||
    pixInner !== state.pixelInnerSizeM ||
    cellGrid !== state.cellGrid       ||
    innerM   !== state.gridInnerSizeM;

  try {
    await api.saveProjectSettings(state.project.id, uaSettings);
    setState({
      assessmentMode: mode, plotSizeM: sizeM, pointBoxSizeM: boxM,
      subPointGrid: grid, pixelInnerSizeM: pixInner, pixelGridLines: pixLines,
      cellGrid, gridInnerSizeM: innerM,
      aggregationRule: aggRule, aggregationThreshold: aggPct,
    });
    // Patch local project object too
    Object.assign(state.project, uaSettings);
    if (geometryChanged) {
      setState({ subPointResults: _rebuildUnitResults(), selectedSubPointIdx: null });
    }
    _updateUABadge();
    closeProjectSettings();
    // Re-render current plot with new settings
    if (state.currentIndex >= 0) {
      setState({ selectedSubPointIdx: null });
      navigateToPlot(state.plots[state.currentIndex]);
      _updateClassifyPanelHeader();
      updateSubmitBtn();
    }
  } catch (e) { errMsg('projectSettingsMsg', e.message); }
}

// ── Plot list ─────────────────────────────────────────────────────────────
// All plots (with their index into state.plots) in plot-list order: by ID.
function _sortedPlots() {
  return state.plots
    .map((p,i) => ({...p, idx:i}))
    .sort((a,b) => String(a.id).localeCompare(String(b.id), undefined, { numeric:true }));
}

// Whether a plot belongs to the active tab (All / Pending / Done / Disagree / Partial).
function _inCurrentFilter(p) {
  if (state.currentFilter === 'pending') return !p.completed;
  if (state.currentFilter === 'done')    return  p.completed;
  if (state.currentFilter === 'disagree' || state.currentFilter === 'partial')
    return matchesReviewFilter(p.id, state.currentFilter);
  return true;
}

function renderPlotList({ keepScroll = false } = {}) {
  const schema = state.project?.classSchema || [];
  const list   = $('plotList');
  list.innerHTML = '';

  let activeEl = null;
  _sortedPlots()
    .filter(_inCurrentFilter)
    .forEach(p => {
      const showUserLabel = state.currentFilter === 'done' && p.completed;
      const tagCls = showUserLabel
        ? schema.find(c => String(c.code) === String(p.resultCode))
        : schema.find(c => String(c.code) === String(p.refCode));
      // Reference badges follow the show/hide reference switch.
      const hideRef = !showUserLabel && !state.showReference;
      const fallbackLabel = showUserLabel ? p.resultLabel : p.refLabel;
      const div = document.createElement('div');
      div.className = `plot-item ${p.idx===state.currentIndex?'active':''} ${p.completed?'completed':''}`;
      if (p.idx === state.currentIndex) activeEl = div;
      div.onclick = () => goToPlot(p.idx);
      div.innerHTML = `
        <div class="plot-status ${p.completed?'done':'pending'}"></div>
        <div class="plot-info">
          <div class="plot-id">Plot #${p.id}</div>
          <div class="plot-label">${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}</div>
        </div>
        ${isReviewProject()
          ? reviewBadgeHtml(p.id)
          : hideRef ? ''
          : tagCls
          ? `<span class="plot-molca-badge" style="background:${tagCls.color}">${tagCls.label}</span>`
          : (fallbackLabel ? `<span class="plot-molca-badge" style="background:#555;color:#fff">${fallbackLabel}</span>` : '')}`;
      list.appendChild(div);
    });

  // Pin the current plot to the top of the list so it's always visible on
  // navigation. Skip in "pending" (user just wants what's left) and when a tab
  // switch asked to keep the remembered scroll position.
  if (activeEl && !keepScroll && state.currentFilter !== 'pending')
    list.scrollTop = activeEl.offsetTop - list.offsetTop;
}

function updateProgress() {
  const done  = state.plots.filter(p => p.completed).length;
  const total = state.plots.length;
  const pct   = total ? done/total*100 : 0;
  $('progressFill').style.width = pct + '%';
  $('progressText').textContent = `${done} / ${total}`;
}

export function filterPlots(type) {
  const list = $('plotList');
  // Remember where the user was in the tab they're leaving.
  if (list) state.filterScroll[state.currentFilter] = list.scrollTop;
  setState({ currentFilter: type });
  _syncFilterTabs();
  renderPlotList({ keepScroll: true });
  // Restore the entered tab's remembered position (top/first-by-ID the first time).
  if (list) list.scrollTop = state.filterScroll[type] || 0;
}

function _syncFilterTabs() {
  ['all','pending','done','disagree','partial'].forEach(t =>
    $(`filter-${t}`)?.classList.toggle('active', t === state.currentFilter));
}

export function setRandomNav(on) {
  setState({ randomNav: !!on });
  const btn = $('toggle-random-nav');
  if (btn) { btn.classList.toggle('active', !!on); btn.textContent = on ? 'Random' : 'Sequential'; }
}
export function toggleRandomNav() { setRandomNav(!state.randomNav); }

// ── Light / dark theme ────────────────────────────────────────────────────
// html[data-theme="light"] switches the CSS variables; the choice is kept in
// localStorage and applied before first paint by a script in index.html.
function _syncThemeBtn() {
  const light = document.documentElement.dataset.theme === 'light';
  const btn = $('themeToggleBtn');
  if (!btn) return;
  btn.textContent = light ? '☾' : '☀';
  btn.title = light ? 'Switch to dark mode' : 'Switch to light mode';
}

export function toggleTheme() {
  const root  = document.documentElement;
  const light = root.dataset.theme !== 'light';
  if (light) root.dataset.theme = 'light'; else delete root.dataset.theme;
  try { localStorage.setItem('theme', light ? 'light' : 'dark'); } catch { /* storage blocked */ }
  _syncThemeBtn();
  renderNdviForCurrentPlot();   // redraw the NDVI chart in the new colours
}

// ── Reference label show / hide ───────────────────────────────────────────
// One switch for the classify panel's "Reference:" line and the plot list's
// reference badges (persisted in localStorage).
function _refLineHtml(p) {
  if (!state.showReference) return 'Reference: <span style="color:var(--text-dim)">hidden</span>';
  const schema   = state.project?.classSchema || [];
  // Fall back to meta CDL columns when the CSV used non-standard names
  const refCode  = p.refCode  ?? p.meta?.cdl_label_code ?? null;
  const refLabel = p.refLabel ?? p.meta?.cdl_label_name ?? (refCode ? String(refCode) : null);
  const refCls   = schema.find(c => String(c.code) === String(refCode));
  const refColor = refCls?.color || '#aaa';
  const refText  = refCls ? `${refCls.label} (${refCode})` : (refLabel || '–');
  return `Reference: <span style="color:${refColor}">${refText}</span>`;
}

function _syncRefToggle() {
  const btn = $('toggle-ref');
  if (!btn) return;
  btn.classList.toggle('off', !state.showReference);
  btn.textContent = state.showReference ? '👁' : '🙈';
  btn.title = state.showReference ? 'Hide reference label' : 'Show reference label';
}

export function toggleReference() {
  setState({ showReference: !state.showReference });
  try { localStorage.setItem('showReference', state.showReference ? '1' : '0'); } catch { /* storage blocked */ }
  _syncRefToggle();
  const p = state.plots[state.currentIndex];
  const line = $('molcaRef')?.querySelector('.ref-line');
  if (p && line) line.innerHTML = _refLineHtml(p);
  renderPlotList({ keepScroll: true });
}

// ── Navigation ────────────────────────────────────────────────────────────
export function goToPlot(index) {
  const { plots } = state;
  if (index < 0 || index >= plots.length) return;
  setState({ currentIndex: index, selectedSubPointIdx: null });
  const p = plots[index];

  navigateToPlot(p);
  setState({ isFirstPlotLoad: false });

  _startTimer();
  _updateImageSourceDisplay();

  const schema    = state.project?.classSchema || [];
  const userCls   = schema.find(c => String(c.code) === String(p.resultCode));
  const userColor = userCls?.color || '#888';
  const userText  = userCls ? `${userCls.label} (${p.resultCode})` : (p.resultLabel || null);
  $('molcaRef').innerHTML =
    `<span class="ref-line">${_refLineHtml(p)}</span>` +
    (userText ? `<br><span style="opacity:.85;">Your label: <span style="color:${userColor}">${userText}</span></span>` : '');

  // Only a real level is pre-selected — a review's consensus row stores both
  // labelers' confidences as text, which must not be resubmitted as the reviewer's.
  const conf = ['High', 'Medium', 'Low'].includes(p.confidence) ? p.confidence : null;
  setState({ selectedClass: p.resultCode??null, selectedConfidence: conf });
  renderAnnotationInputs(p);
  renderClassButtons();
  updateConfidenceUI();
  updateSubmitBtn();
  $('btn-ge').disabled = false;
  $('plotCounter').textContent = `${index+1} / ${plots.length}`;
  renderPlotList();
  _updateClassifyPanelHeader();
  renderCompareCard(p);

  if (state.ndviPanelOpen) renderNdviForCurrentPlot();

  // In pixel/grid mode: auto-select the first unclassified sub-point / cell
  if (_isMultiUnit()) {
    const firstUnclassified = _firstUnclassifiedSubPoint(p.id);
    if (firstUnclassified != null) {
      setState({ selectedSubPointIdx: firstUnclassified });
      highlightSubPoint(null, firstUnclassified);
    } else {
      // null ⇒ every unit of the current geometry is classified
      _showSubPointSummary(p.id);
    }
    _updateSubPointProgress(p.id);
  }
  // Last, so Google Earth Pro gets the selected class and auto-selected unit.
  _syncKml(p);
}

// Next / Prev stay inside the active tab (e.g. Disagree only), in plot-list
// order. Next prefers an unlabeled plot; once every plot of the tab is
// labeled it keeps cycling through the tab so labels can be re-checked.
export function nextPlot() {
  const sorted = _sortedPlots();
  const pos  = sorted.findIndex(p => p.idx === state.currentIndex);
  // The tab's other plots, starting after the current one and wrapping around.
  const ring = [...sorted.slice(pos + 1), ...sorted.slice(0, Math.max(pos, 0))].filter(_inCurrentFilter);
  if (!ring.length) return;
  const pending = ring.filter(p => !p.completed);
  if (state.randomNav) {
    const pool = pending.length ? pending : ring;
    goToPlot(pool[Math.floor(Math.random()*pool.length)].idx);
    return;
  }
  goToPlot((pending[0] || ring[0]).idx);
}

export function prevPlot() {
  const sorted = _sortedPlots();
  const pos = sorted.findIndex(p => p.idx === state.currentIndex);
  for (let i = pos - 1; i >= 0; i--) {
    if (_inCurrentFilter(sorted[i])) { goToPlot(sorted[i].idx); return; }
  }
}

export function openGoogleEarth() {
  const p = state.plots[state.currentIndex];
  if (!p) return;
  const d = Math.max(50, Number(state.geRange) || 1000);
  window.open(
    `https://earth.google.com/web/@${p.lat},${p.lon},0a,${d}d,35y,0h,0t,0r`,
    '_blank', 'noopener'
  );
}

// ── GEP source tracking ───────────────────────────────────────────────────
export function toggleGepMode() {
  const gepActive = !state.gepActive;
  setState({ gepActive, gepYear: gepActive ? state.gepYear : '' });
  const btn   = $('btn-gep');
  const input = $('gepYearInput');
  if (btn)   btn.classList.toggle('gep-active', gepActive);
  if (input) input.style.display = gepActive ? 'inline-block' : 'none';
  if (!gepActive && input) input.value = '';
  _updateImageSourceDisplay();
}

export function onGepYearInput(value) {
  setState({ gepYear: value.trim() });
  _updateImageSourceDisplay();
}

export function _updateImageSourceDisplay() {
  const el = document.getElementById('imageSrcIndicator');
  if (!el) return;
  const { source, date } = _readActiveImageSource();
  el.textContent = (date && date !== 'current') ? `${source} · ${date}` : source;
}

// Returns { source, date } for the currently active left basemap.
function _readActiveImageSource() {
  if (state.gepActive) {
    return { source: 'Google Earth Pro', date: state.gepYear || '' };
  }
  // Review: the Final labels are drawn on the Final map window's imagery.
  if (isReviewProject() && isFinalMapOpen()) return finalImageSource();
  switch (state.leftBasemap) {
    case 'esri': {
      const year = document.getElementById('esri-year')?.value || '';
      return { source: 'ESRI Wayback', date: year };
    }
    case 'sentinel2': {
      const year = document.getElementById('s2-year')?.value || '';
      return { source: 'Sentinel-2', date: year };
    }
    case 'planet': {
      const year  = document.getElementById('planet-year')?.value  || '';
      const month = document.getElementById('planet-month')?.value || '';
      return { source: 'Planet', date: month ? `${year}-${month}` : year };
    }
    case 'bing':
      return { source: 'Bing', date: 'current' };
    default:
      return { source: 'Google', date: 'current' };
  }
}

// ── Per-point timer ───────────────────────────────────────────────────────
let _timerIntervalId = null;

function _elapsedMs() {
  const acc = state.timerAccumulatedMs || 0;
  if (!state.timerStartedAt || state.timerPaused) return acc;
  return acc + (Date.now() - state.timerStartedAt);
}

function _startTimer() {
  clearInterval(_timerIntervalId);
  setState({ timerStartedAt: Date.now(), timerAccumulatedMs: 0, timerPaused: false });
  _timerIntervalId = setInterval(_tickTimer, 1000);
  _tickTimer();
  _refreshTimerBtn();
}

function _stopTimer() {
  clearInterval(_timerIntervalId);
  _timerIntervalId = null;
  const seconds = Math.round(_elapsedMs() / 1000);
  setState({ timerStartedAt: null, timerAccumulatedMs: 0, timerPaused: false });
  _tickTimer();
  return seconds;
}

function _tickTimer() {
  const el = $('timerDisplay');
  if (!el) return;
  const total = Math.floor(_elapsedMs() / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  el.textContent = `${m}:${s.toString().padStart(2, '0')}`;
}

function _refreshTimerBtn() {
  const btn = $('timerPauseBtn');
  if (btn) btn.textContent = state.timerPaused ? '▶' : '⏸';
}

// If the timer is paused when the user starts classifying, resume it silently
// and flash a brief "resumed" notification so they know it's running again.
function _autoResumeTimer() {
  if (!state.timerPaused) return;
  toggleTimerPause();
  const notif = $('timerResumedNotif');
  if (!notif) return;
  notif.style.opacity = '1';
  setTimeout(() => { notif.style.opacity = '0'; }, 1800);
}

export function toggleTimerPause() {
  if (state.timerPaused) {
    setState({ timerStartedAt: Date.now(), timerPaused: false });
    _timerIntervalId = setInterval(_tickTimer, 1000);
  } else {
    clearInterval(_timerIntervalId);
    _timerIntervalId = null;
    setState({ timerAccumulatedMs: _elapsedMs(), timerStartedAt: null, timerPaused: true });
  }
  _refreshTimerBtn();
  _tickTimer();
}

// Builds the pixelMode payload for /kml/update from current state.
// Pixel mode sends subPointGrid; grid mode sends cellGrid (+ inner size) so
// the KML route can draw cell polygons instead of sub-point placemarks.
function _buildPixelModeForKml(plotId) {
  if (!_isMultiUnit()) return null;
  const spRes  = state.subPointResults[plotId] || {};
  const schema = state.project?.classSchema || [];
  const payload = {
    plotSizeM:       state.plotSizeM,
    selectedIdx:     state.selectedSubPointIdx,
    subPointResults: Object.entries(spRes).map(([idx, v]) => {
      const cls = schema.find(c => String(c.code) === String(v.code));
      return { idx: Number(idx), code: v.code, label: v.label, color: cls?.color || '#888888' };
    }),
  };
  if (state.assessmentMode === 'grid') {
    payload.cellGrid       = state.cellGrid;
    payload.gridInnerSizeM = state.gridInnerSizeM;
  } else {
    payload.subPointGrid    = state.subPointGrid;
    payload.pixelInnerSizeM = state.pixelInnerSizeM;
    payload.pixelGridLines  = state.pixelGridLines;
  }
  return payload;
}

function _syncKml(p) {
  if (!p) return;
  api.updateKML(p.lat, p.lon, p.id, _kmlLabel(p), state.geRange, _buildPixelModeForKml(p.id));
}

// Point-mode placemark name: the reference label, or — in a review — the
// Final class (picked but not yet submitted, else saved), like the Final map.
function _kmlLabel(p) {
  if (!isReviewProject()) return state.showReference ? (p.refLabel || '') : '';
  const schema = state.project?.classSchema || [];
  const picked = schema.find(c => String(c.code) === String(state.selectedClass));
  const label  = picked?.label || state.project.results?.[p.id]?.label;
  return `Final: ${label || 'not labeled'}`;
}

export function onGeRangeInput(value) {
  const v = Math.max(50, Math.min(5000, Number(value) || 1000));
  setState({ geRange: v });
  localStorage.setItem('geRange', String(v));
  const label = $('geRangeLabel');
  if (label) label.textContent = `${v} m`;
  api.updateKMLRange(v);
}

// ── Sub-point / cell helpers ──────────────────────────────────────────────
// Pixel and grid mode share the whole per-unit classification flow: cells are
// tracked in state.subPointResults keyed by the same row-major idx.
function _isMultiUnit() {
  return state.assessmentMode === 'pixel' || state.assessmentMode === 'grid';
}

function _unitNoun() {
  return state.assessmentMode === 'grid' ? 'cell' : 'sub-point';
}

function _subPointTotal() {
  if (state.assessmentMode === 'grid') {
    const n = parseInt(state.cellGrid) || 3;
    return n * n;
  }
  const n = parseInt(state.subPointGrid) || 5;
  return n * n;
}

// Count of classified units belonging to the CURRENT grid geometry. Entries
// with idx >= the current total (left over from an earlier mode / grid
// setting) are ignored everywhere — header, submit gate, aggregation — so
// the three always agree.
function _unitDone(plotId) {
  const total = _subPointTotal();
  const spRes = state.subPointResults[plotId] || {};
  return Object.keys(spRes).filter(idx => Number(idx) < total).length;
}

// A stored result's units are only meaningful under the geometry they were
// assessed with. They are restored for display / re-classification ONLY when
// that geometry matches the current settings — otherwise labels made at
// different positions would masquerade as valid units of the new layout and
// could be resubmitted as such.
function _unitsMatchCurrentGeometry(r) {
  const isGrid = state.assessmentMode === 'grid';
  const units  = isGrid ? r.cells : r.subPoints;   // cross-mode data never matches
  if (!Array.isArray(units)) return false;
  if (r.uaSizeM != null && Number(r.uaSizeM) !== Number(state.plotSizeM)) return false;
  const storedGrid = isGrid ? r.cellGrid : r.subPointGrid;
  if (storedGrid != null) {
    if (storedGrid !== (isGrid ? state.cellGrid : state.subPointGrid)) return false;
    if (isGrid  && r.cellCoverageM     != null && Number(r.cellCoverageM)     !== gridCoverSizeM())  return false;
    if (!isGrid && r.subPointCoverageM != null && Number(r.subPointCoverageM) !== pixelCoverSizeM()) return false;
    return true;
  }
  // Legacy result without stored geometry: best effort — match by unit count
  return units.length === _subPointTotal();
}

// Rebuild the per-unit results map from the project's stored results
// (subPoints in pixel mode, cells in grid mode). Used on project load and
// after grid-geometry settings changes, where unsubmitted in-progress unit
// labels would otherwise go stale against the new geometry.
function _rebuildUnitResults() {
  const res = {};
  Object.entries(state.project?.results || {}).forEach(([plotId, r]) => {
    if (!_unitsMatchCurrentGeometry(r)) return;
    const units = state.assessmentMode === 'grid' ? r.cells : r.subPoints;
    res[plotId] = {};
    units.forEach(u => { res[plotId][u.idx] = { code: u.code, label: u.label }; });
  });
  return res;
}

function _firstUnclassifiedSubPoint(plotId) {
  const total = _subPointTotal();
  const spRes = state.subPointResults[plotId] || {};
  for (let i = 0; i < total; i++) {
    if (!spRes[i]) return i;
  }
  return null;
}

function _nextSubPointIndex(currentIdx) {
  const total = _subPointTotal();
  const next = currentIdx + 1;
  return next < total ? next : null;
}

function _updateClassifyPanelHeader() {
  const header = $('classifyHeader');
  const subPtInfo = $('subPointInfo');
  if (!header || !subPtInfo) return;

  if (_isMultiUnit()) {
    const p     = state.plots[state.currentIndex];
    const total = _subPointTotal();
    const done  = p ? _unitDone(p.id) : 0;
    const noun  = _unitNoun();
    const nounCap = noun.charAt(0).toUpperCase() + noun.slice(1);
    if (isReviewProject()) {
      // The A / B / Final matrix in the compare card replaces the dots.
      subPtInfo.style.display = 'none';
      header.textContent = `${nounCap} ${(state.selectedSubPointIdx ?? 0) + 1} of ${total} · Final ${done}/${total}`;
      renderCompareCard(p);
      return;
    }
    subPtInfo.style.display = 'block';
    subPtInfo.innerHTML = `
      <div class="sp-progress-label">${nounCap}s: <strong>${done}/${total}</strong></div>
      <div class="sp-dots">${_renderSubPointDots(p?.id, total, nounCap)}</div>`;
    subPtInfo.querySelectorAll('.sp-dot').forEach(dot => {
      const idx = Number(dot.dataset.idx);
      const select = () => { if (!Number.isNaN(idx)) selectSubPoint(idx); };
      dot.addEventListener('click', select);
      dot.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select();
        }
      });
    });
    header.textContent = done < total
      ? `${nounCap} ${(state.selectedSubPointIdx ?? 0) + 1} of ${total}`
      : 'Plot Summary';
  } else {
    header.textContent = 'Classify This Plot';
    subPtInfo.style.display = 'none';
  }
}

function _renderSubPointDots(plotId, total, nounCap = 'Sub-point') {
  const spRes = state.subPointResults[plotId] || {};
  const schema = state.project?.classSchema || [];
  return Array.from({ length: total }, (_, i) => {
    const sp  = spRes[i];
    const cls = sp ? schema.find(c => String(c.code) === String(sp.code)) : null;
    const color = cls ? cls.color : (sp ? '#888' : 'var(--surface-2)');
    const border = i === state.selectedSubPointIdx ? '2px solid #f59e0b' : '1px solid var(--muted)';
    return `<span class="sp-dot" data-idx="${i}" role="button" tabindex="0" style="background:${color};border:${border}" title="${nounCap} ${i+1}"></span>`;
  }).join('');
}

function _updateSubPointProgress(plotId) {
  _updateClassifyPanelHeader();
}

function _showSubPointSummary(plotId) {
  const result = computePlotLabel(plotId);
  const schema = state.project?.classSchema || [];
  const cls    = schema.find(c => String(c.code) === String(result.code));
  const ref    = $('molcaRef');
  if (ref) {
    // Replace (not skip) an existing line so it tracks re-classified units.
    ref.querySelector('.agg-line')?.remove();
    ref.insertAdjacentHTML('beforeend',
      `<span class="agg-line"><br><span style="opacity:.85;">Aggregated: <span style="color:${cls?.color||'#22c55e'}">${result.label}</span> (${result.pct}%)</span></span>`);
  }
  updateSubmitBtn();
}

// Compute the plot-level LULC class from its sub-point / cell results.
// Only units of the current grid geometry (idx < total) are aggregated.
export function computePlotLabel(plotId) {
  const spRes    = state.subPointResults[plotId] || {};
  const maxUnits = _subPointTotal();
  const units    = Object.entries(spRes)
    .filter(([idx]) => Number(idx) < maxUnits)
    .map(([, v]) => v);
  const counts = {};
  units.forEach(({ code, label }) => {
    const k = String(code);
    counts[k] = counts[k] || { code, label, n: 0 };
    counts[k].n++;
  });

  const total = units.length;
  if (!total) return null;

  if (state.aggregationRule === 'threshold') {
    // Winner must clear the threshold
    const winner = Object.values(counts).find(c => c.n / total >= state.aggregationThreshold);
    if (winner) return { code: winner.code, label: winner.label, pct: Math.round(winner.n / total * 100) };
    // Fall back to majority if no class crosses threshold
  }

  // Majority: class with most votes wins
  const winner = Object.values(counts).sort((a, b) => b.n - a.n)[0];
  return { code: winner.code, label: winner.label, pct: Math.round(winner.n / total * 100) };
}

// ── Classification — Point Mode ───────────────────────────────────────────
export function selectClass(code) {
  _autoResumeTimer();
  if (_isMultiUnit()) {
    _classifySubPoint(code);
    return;
  }
  setState({ selectedClass: code });
  renderClassButtons();
  updateSubmitBtn();
  if (isReviewProject()) {
    // Point-mode review: show the pending Final class in the Final window
    // and in Google Earth Pro.
    _ensureFinalMapOpen();
    redrawPlotOverlays(state.plots[state.currentIndex]);
    renderCompareCard(state.plots[state.currentIndex]);
    _syncKml(state.plots[state.currentIndex]);
  }
}

// Review: labeling edits the Final layer — show it in its map window.
function _ensureFinalMapOpen() {
  if (isReviewProject() && !isFinalMapOpen()) { openFinalMap(); _updateImageSourceDisplay(); }
}

// ── Classification — Pixel / Grid Mode (sub-points / cells) ───────────────
// Called when user clicks a sub-point circle or cell rectangle on the map
// (in a review: on the A, B or Final map, or a square in the compare matrix).
export function selectSubPoint(idx) {
  const prev = state.selectedSubPointIdx;
  setState({ selectedSubPointIdx: idx });
  highlightSubPoint(prev, idx);
  _updateClassifyPanelHeader();
  setState({ selectedClass: null });
  renderClassButtons();
  _syncKml(state.plots[state.currentIndex]);
}

function _classifySubPoint(classCode) {
  const p   = state.plots[state.currentIndex];
  if (!p) return;
  _ensureFinalMapOpen();
  const idx = state.selectedSubPointIdx ?? 0;

  const schema = state.project?.classSchema || [];
  const cls    = schema.find(c => String(c.code) === String(classCode));

  const spResults = { ...state.subPointResults };
  spResults[p.id] = { ...(spResults[p.id] || {}), [idx]: { code: classCode, label: cls?.label || '' } };

  // Clear selectedSubPointIdx BEFORE refreshSubPoint so the just-classified
  // circle gets its class colour, not the "selected" orange highlight.
  setState({ subPointResults: spResults, selectedClass: null, selectedSubPointIdx: null });

  refreshSubPoint(p.id, idx);
  renderClassButtons();
  _updateSubPointProgress(p.id);

  // Advance in index order so reclassification follows the same next-point flow.
  const next = _nextSubPointIndex(idx);
  if (next != null) {
    setState({ selectedSubPointIdx: next });
    highlightSubPoint(null, next);
  } else {
    _showSubPointSummary(p.id);
  }
  updateSubmitBtn();
  _updateClassifyPanelHeader();
  _syncKml(p);
}

export function setConfidence(level) {
  setState({ selectedConfidence: level });
  updateConfidenceUI();
  updateSubmitBtn();
}

function updateConfidenceUI() {
  document.querySelectorAll('.conf-btn').forEach(b =>
    b.classList.toggle('selected', b.textContent === state.selectedConfidence));
}

function updateSubmitBtn() {
  const btn = $('submitBtn');
  if (_isMultiUnit()) {
    const p     = state.plots[state.currentIndex];
    const total = _subPointTotal();
    const done  = p ? _unitDone(p.id) : 0;
    btn.disabled = done < total;
    btn.textContent = done < total
      ? `${total - done} ${_unitNoun()}s remaining`
      : 'Submit Plot & Next →';
  } else {
    btn.disabled    = !state.selectedClass;
    btn.textContent = 'Submit & Next →';
  }
}

export async function submitClassification() {
  if (!state.project) return;

  if (_isMultiUnit()) {
    await _submitPixelPlot();
  } else {
    await _submitPointPlot();
  }
}

async function _submitPointPlot() {
  if (!state.selectedClass) return;
  const schema  = state.project.classSchema || [];
  const cls     = schema.find(c => c.code === state.selectedClass);
  const plotIdx = state.currentIndex;
  const annotations = readAnnotationInputs();
  const { source: imageSource, date: imageDate } = _readActiveImageSource();
  const timeSpentSeconds = _stopTimer();
  const result  = {
    code:        state.selectedClass,
    label:       cls?.label || '',
    confidence:  state.selectedConfidence,
    annotations,
    imageSource,
    imageDate,
    timeSpentSeconds,
    assessmentMode: 'point',
    ..._reviewStamp('reviewer'),
  };
  _commitResult(plotIdx, result);
}

// Review projects record how each final label was reached and by whom.
function _reviewStamp(resolvedBy) {
  return isReviewProject() ? { resolvedBy, reviewer: state.review?.reviewer || '' } : {};
}

// Store a submitted result locally + on the server, then move on.
function _commitResult(plotIdx, result) {
  const plotId = state.plots[plotIdx].id;
  const plots = [...state.plots];
  plots[plotIdx] = { ...plots[plotIdx], resultCode:result.code, resultLabel:result.label,
                     confidence:result.confidence, annotations:result.annotations, completed:true };
  const results = { ...(state.project.results || {}),
                    [plotId]: { ...result, savedAt: new Date().toISOString() } };
  setState({ plots, project: { ...state.project, results },
             selectedClass:null, selectedConfidence:null, selectedSubPointIdx:null });

  clearAnnotationInputs();
  updateProgress();
  renderPlotList();
  api.saveResult(state.project.id, plotId, result).catch(console.error);
  nextPlot();
}

async function _submitPixelPlot() {
  const plotIdx = state.currentIndex;
  const p       = state.plots[plotIdx];
  const plotId  = p.id;

  const total = _subPointTotal();
  const spRes = state.subPointResults[plotId] || {};
  // Only units of the current grid geometry are submitted; entries left over
  // from an earlier mode / grid setting are ignored, never persisted.
  const units = Object.entries(spRes)
    .filter(([idx]) => Number(idx) < total)
    .map(([idx, v]) => ({ idx: Number(idx), ...v }));
  if (units.length < total) return;

  const agg    = computePlotLabel(plotId);
  if (!agg) return;

  const annotations = readAnnotationInputs();
  const { source: imageSource, date: imageDate } = _readActiveImageSource();
  const timeSpentSeconds = _stopTimer();
  const result = {
    code:        agg.code,
    label:       agg.label,
    confidence:  state.selectedConfidence,
    annotations,
    imageSource,
    imageDate,
    timeSpentSeconds,
    // The assessment geometry is stored with the result so exports stay
    // truthful even if the project's settings change later. Grid mode stores
    // its per-unit labels under `cells` so exports and reloads can tell the
    // two multi-unit modes apart.
    assessmentMode: state.assessmentMode,
    uaSizeM:        state.plotSizeM,
    ...(state.assessmentMode === 'grid'
      ? { cellGrid: state.cellGrid, cellCoverageM: gridCoverSizeM(), cells: units }
      : { subPointGrid: state.subPointGrid, subPointCoverageM: pixelCoverSizeM(), subPoints: units }),
    ..._reviewStamp('reviewer'),
  };
  _commitResult(plotIdx, result);
}

// Review: label the selected Final unit with the class labeler A or B gave
// that unit, then advance like a class hotkey (point mode: pick their class).
// Confidence stays the reviewer's own.
export function useReviewSource(side) {
  const p    = state.plots[state.currentIndex];
  const item = p && state.review?.items?.[p.id];
  if (!item) return;
  if (!_isMultiUnit()) {
    // Point mode: their class — or, compared by a column, the class their value names.
    const code = state.review?.compareBy ? item[`class${side}`] : item[side]?.code;
    if (code != null) selectClass(code);
    return;
  }
  const src = item[side];
  if (!src) return;
  if (!_unitsMatchCurrentGeometry(src)) {
    alert(`${side}'s ${_unitNoun()}s were drawn with a different grid than this review uses — they cannot be copied. Label them directly instead.`);
    return;
  }
  const idx  = state.selectedSubPointIdx ?? 0;
  const unit = (state.assessmentMode === 'grid' ? src.cells : src.subPoints).find(u => u.idx === idx);
  if (unit) selectClass(unit.code);   // labels this unit and moves to the next
}

async function createReview() {
  const id = await submitCreateReview();
  if (id) await loadProject(id);
}

// Review settings changed names (possibly rewriting merged values and
// columns on the server): reload, staying on the same tab and plot.
async function saveReviewSettings() {
  if (!(await _saveReviewSettings())) return;
  const plotId = state.plots[state.currentIndex]?.id;
  const tab    = state.currentFilter;
  await loadProject(state.project.id);
  filterPlots(tab);
  const idx = state.plots.findIndex(p => p.id === plotId);
  if (idx >= 0) goToPlot(idx);
}

// ── Settings ──────────────────────────────────────────────────────────────
function refreshKeyBadges() {
  return api.getKeyStatus().then(s => {
    setKeyBadge('planetKeyStatus', s.planet);
    setKeyBadge('shIdStatus',      s.sentinel_hub_id);
    setKeyBadge('shSecretStatus',  s.sentinel_hub_sec);
    setKeyBadge('geeProjectStatus', s.gee_project);
    // Earth Engine auth is a credential file, not a saved key — reflect it as
    // a coloured status line plus a nudge to the copyable command below.
    const auth = $('geeAuthStatus');
    if (auth) {
      auth.textContent = s.gee_authenticated ? 'Authenticated ✓' : 'Not authenticated';
      auth.style.color = s.gee_authenticated ? 'var(--success)' : 'var(--warning)';
    }
    const help = $('geeAuthHelp');
    if (help) help.style.display = s.gee_authenticated ? 'none' : '';
  });
}

export function openSettings() {
  $('planetApiKey').value     = '';
  $('shClientId').value       = '';
  $('shClientSecret').value   = '';
  $('geeProjectId').value     = '';
  errMsg('settingsMsg', '');
  refreshKeyBadges().catch(()=>{});
  show('settingsModal');
}

export async function copyGeeAuthCmd() {
  try { await navigator.clipboard.writeText('earthengine authenticate'); } catch (_) {}
}
export function closeSettings() { hide('settingsModal'); }

export async function saveSettings() {
  const planet              = $('planetApiKey').value.trim();
  const sentinel_hub_id     = $('shClientId').value.trim();
  const sentinel_hub_secret = $('shClientSecret').value.trim();
  const gee_project         = $('geeProjectId').value.trim();
  const payload = {};
  if (planet)              payload.planet              = planet;
  if (sentinel_hub_id)     payload.sentinel_hub_id     = sentinel_hub_id;
  if (sentinel_hub_secret) payload.sentinel_hub_secret = sentinel_hub_secret;
  if (gee_project)         payload.gee_project         = gee_project;
  if (Object.keys(payload).length === 0) {
    errMsg('settingsMsg','Enter at least one credential to save.');
    return;
  }
  try {
    await api.saveKeys(payload);
    await refreshKeyBadges();
    errMsg('settingsMsg','');
    closeSettings();
  } catch (e) { errMsg('settingsMsg', e.message); }
}

export async function clearKey(which) {
  await api.deleteKeys({ [which]:true });
  await refreshKeyBadges();
}

// ── Demo data ─────────────────────────────────────────────────────────────
export async function loadDemoData() {
  hide('welcomeOverlay');
  const demoCSV = `PLOTID,LAT,LON,ref_code,ref_label
1,0.5856,27.740,20,Forest
4,7.5617,13.775,5,Shrubland
5,7.2322,17.579,5,Shrubland
549,14.360,40.269,12,Bareland
694,2.3573,22.826,9,Wetland
695,14.028,9.587,15,Water
1100,1.5213,9.654,20,Forest
1120,1.8093,9.766,7,Grassland
1121,1.7711,9.761,12,Bareland
1140,1.0053,9.583,13,Built-up`;

  let molcaClasses = [];
  try { molcaClasses = (await api.getPreset('molca')).classes; } catch (_) {}

  const blob = new Blob([demoCSV], { type:'text/csv' });
  const file = new File([blob], 'demo.csv', { type:'text/csv' });

  try {
    const { id } = await api.createProject('Demo Project', molcaClasses, file, { assessmentMode:'point' });
    await loadProject(id);
  } catch (e) { alert(`Demo data error: ${e.message}`); }
}

// ── Drag & drop setup ─────────────────────────────────────────────────────
function setupDropZone() {
  const zone = $('dropZone');
  if (!zone) return;
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', e => {
    e.preventDefault(); zone.classList.remove('dragover');
    const f = e.dataTransfer.files[0];
    if (f) applyFile(f);
  });
  $('newProjectFile')?.addEventListener('change', e => { if (e.target.files[0]) applyFile(e.target.files[0]); });
}

function applyFile(file) {
  $('dropZoneLabel').textContent = `📄 ${file.name}`;
  try { const dt = new DataTransfer(); dt.items.add(file); $('newProjectFile').files = dt.files; } catch (_) {}
}

// ── Keyboard shortcuts ────────────────────────────────────────────────────
document.addEventListener('keydown', (e) => {
  if (['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)) return;
  const schema = state.project?.classSchema || [];
  const cls = schema.find(c => c.key === e.key);
  if (cls) { selectClass(cls.code); return; }
  if (e.key === 'ArrowRight' || e.key === 'n') nextPlot();
  if (e.key === 'ArrowLeft'  || e.key === 'p') prevPlot();
  if ((e.key === 'Enter' || e.key === ' ') && !$('submitBtn').disabled) {
    e.preventDefault();
    submitClassification();
  }
  if (e.key === 'h') setConfidence('High');
  if (e.key === 'm') setConfidence('Medium');
  if (e.key === 'l') setConfidence('Low');
});

// ── Expose on window.app (for HTML onclick handlers) ─────────────────────
window.app = {
  openCreateProjectModal, closeCreateProjectModal, createNewProject, onPresetChange,
  onCreateAssessModeChange,
  setProjectSort, showProjectListView, deleteCurrentProject,
  importProjectFile, onImportProjectFile, exportProjectFile, loadDemoData,
  openCreateReviewModal, closeCreateReviewModal, compareReviewSources, createReview,
  onReviewSourceChange, useReviewSource, closeReviewSettings, saveReviewSettings,
  // Final map window: the image-source line tracks the window's imagery.
  openFinalMap:    () => { openFinalMap();    _updateImageSourceDisplay(); },
  closeFinalMap:   () => { closeFinalMap();   _updateImageSourceDisplay(); },
  setFinalBasemap: () => { setFinalBasemap(); _updateImageSourceDisplay(); },
  goToPlot, nextPlot, prevPlot, filterPlots, toggleRandomNav, setRandomNav, toggleSidebar,
  toggleSplitView,
  switchBasemap:       (name)       => { switchBasemap(name);       _updateImageSourceDisplay(); },
  setMapLayer:         (side, name) => { setMapLayer(side, name);   _updateImageSourceDisplay(); },
  updateEsriYear:      ()           => { updateEsriYear();          _updateImageSourceDisplay(); },
  updateSentinel2Year: ()           => { updateSentinel2Year();     _updateImageSourceDisplay(); },
  updatePlanetParams:  ()           => { updatePlanetParams();      _updateImageSourceDisplay(); },
  selectClass, setConfidence, submitClassification,
  selectSubPoint, computePlotLabel,
  openSettings, closeSettings, saveSettings, clearKey, copyGeeAuthCmd,
  openProjectSettings, closeProjectSettings, saveProjectSettings,
  onSettingsAssessModeChange,
  onCreateCellGridChange, onSettingsCellGridChange,
  onCreateSubGridChange, onSettingsSubGridChange,
  openClassEditor, closeClassEditor, saveClassSchema, saveSchemaAsPreset,
  addEditorClass, applyEditorPreset, exportClassSchema, importClassSchema,
  showClassDescription, closeClassDescription,
  showCanopyInfo, closeCanopyInfo,
  openAnnotationFieldsEditor, closeAnnotationFieldsEditor,
  addAnnotationField, saveAnnotationFields,
  exportCSV, exportGeoJSON, changeExportDir, toggleReference, toggleTheme,
  openGoogleEarth, onGeRangeInput, toggleGepMode, onGepYearInput,
  toggleTimerPause,
  toggleNdviPanel, openNdviPanel, closeNdviPanel,
  fetchNdvi, refreshNdvi, saveNdviGuide, resetNdviGuide,
  toggleNdviGuide, onNdviYearChange, toggleSeasonBand,
};

// ── Start ─────────────────────────────────────────────────────────────────
init();
