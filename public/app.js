// NuGet manager UI. Plain ES modules, no build step.

import { compareVersions, isPrerelease, normalizeVersion } from './version.js';

const token = new URLSearchParams(location.search).get('t') || '';

// ---------------------------------------------------------------- icons

const I = {
  search: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>',
  close: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
  chevDown: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m4 6 4 4 4-4"/></svg>',
  chevUp: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m4 10 4-4 4 4"/></svg>',
  chevRight: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m6 4 4 4-4 4"/></svg>',
  updown: '<svg width="10" height="12" viewBox="0 0 10 14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="m2 5 3-3 3 3M2 9l3 3 3-3"/></svg>',
  pkg: (cls) => `<svg class="pkg-icon ${cls}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M8 1.8 13.5 4.6v6.8L8 14.2 2.5 11.4V4.6z"/><path d="M2.6 4.7 8 7.4l5.4-2.7M8 7.4v6.7"/>${cls === 'direct' ? '<circle cx="12.2" cy="12.2" r="3" fill="currentColor" stroke="var(--bg)" stroke-width="1"/><path d="m10.9 12.2.9.9 1.6-1.7" stroke="var(--bg)" stroke-width="1.1"/>' : ''}</svg>`,
  restore: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M8 2v8m-3.5-3.5L8 10l3.5-3.5M3 13h10"/></svg>',
  reload: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3"/></svg>',
  folder: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 4.5h4l1.5 1.5H14v6.5H2z"/></svg>',
  plus: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3v10M3 8h10"/></svg>',
  up: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 13V3.5M4 7.5l4-4 4 4"/></svg>',
  down: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M8 3v9.5M4 8.5l4 4 4-4"/></svg>',
  ok: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="m3.5 8.5 3 3 6-7"/></svg>',
  minus: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M3.5 8h9"/></svg>',
  trash: '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/></svg>',
  nodotnet: '<svg width="64" height="64" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"><path d="M32 6 54 17v30L32 58 10 47V17z"/><path d="M10.5 17.5 32 28l21.5-10.5M32 28v30"/><path d="M44 40l10 10M54 40 44 50" stroke-linecap="round"/></svg>',
  proj: (ext) => {
    const [label, cls] = { '.fsproj': ['F#', 'fs'], '.vbproj': ['VB', 'vb'] }[ext] || ['C#', 'cs'];
    return `<svg class="proj-icon ${cls}" viewBox="0 0 16 16"><rect x="0.75" y="2.25" width="14.5" height="11.5" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.2"/><text x="8" y="10.6" text-anchor="middle" font-size="6.6" font-weight="700" font-family="-apple-system,Segoe UI,sans-serif" fill="currentColor">${label}</text></svg>`;
  },
};

// ---------------------------------------------------------------- state

const S = {
  tab: 'packages',
  server: null,
  feeds: null,
  feedsError: null,
  selectedFeeds: null, // Set of names, null = all enabled
  prerelease: false,
  query: '',
  scope: '', // '' = whole solution, else project path
  menu: null, // 'feeds' | 'scope' | 'solution'
  search: { seq: 0, loading: false, term: null, packages: [], problems: [], take: 40 },
  latest: new Map(),
  latestRequested: new Set(),
  collapsed: { direct: false, implicit: true, feed: false },
  selected: null,
  detail: null,
  busy: null,
  log: { seq: 0, entries: [] },
  toast: null,
  error: null,
};

const storeKey = () => `zed-nuget:${S.server?.root || ''}`;
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(storeKey()) || '{}');
    if (Array.isArray(p.feeds)) S.selectedFeeds = new Set(p.feeds);
    S.prerelease = !!p.prerelease;
    if (p.collapsed) Object.assign(S.collapsed, p.collapsed);
  } catch {
    /* ignore */
  }
}
function savePrefs() {
  localStorage.setItem(
    storeKey(),
    JSON.stringify({ feeds: S.selectedFeeds ? [...S.selectedFeeds] : null, prerelease: S.prerelease, collapsed: S.collapsed }),
  );
}

// ---------------------------------------------------------------- api

async function api(path, { method = 'GET', body, params } = {}) {
  const url = new URL(path, location.origin);
  if (params) for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { 'X-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `${res.status} ${res.statusText}`);
  return json;
}

const feedParam = () => activeFeeds().map((f) => f.name).join(',');
const preParam = () => (S.prerelease ? '1' : '0');

function activeFeeds() {
  if (!S.feeds) return [];
  if (!S.selectedFeeds) return S.feeds.filter((f) => f.enabled);
  return S.feeds.filter((f) => S.selectedFeeds.has(f.name));
}

// ---------------------------------------------------------------- helpers

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const $ = (sel, root = document) => root.querySelector(sel);
const maxVersion = (list) => [...list].sort((a, b) => compareVersions(b, a))[0];
const projExt = (p) => (p.match(/\.[^.]+$/) || ['.csproj'])[0].toLowerCase();
const byName = (a, b) => a.project.localeCompare(b.project);

function fmtTfm(t) {
  if (!t) return 'Any framework';
  const s = t.trim();
  let m = /^\.?net(?:coreapp)?\s*,?\s*version=v?([\d.]+)/i.exec(s);
  if (/^\.NETCoreApp/i.test(s)) return `.NETCoreApp ${s.replace(/^\.NETCoreApp,?(Version=v)?/i, '')}`.trim();
  if (/^\.NETStandard/i.test(s)) return `.NETStandard ${s.replace(/^\.NETStandard,?(Version=v)?/i, '')}`.trim();
  if (/^\.NETFramework/i.test(s)) return `.NETFramework ${s.replace(/^\.NETFramework,?(Version=v)?/i, '')}`.trim();
  if ((m = /^netstandard([\d.]+)$/i.exec(s))) return `.NETStandard ${m[1]}`;
  if ((m = /^netcoreapp([\d.]+)$/i.exec(s))) return `.NETCoreApp ${m[1]}`;
  if ((m = /^net(\d+\.\d+)(?:-(.+))?$/i.exec(s))) return `.NET ${m[1]}${m[2] ? ` (${m[2]})` : ''}`;
  if ((m = /^net(\d)(\d)(\d)?$/i.exec(s))) return `.NETFramework ${m[1]}.${m[2]}${m[3] ? '.' + m[3] : ''}`;
  return s;
}
function tfmSortKey(t) {
  const f = fmtTfm(t);
  const order = f.startsWith('.NET ') ? 0 : f.startsWith('.NETStandard') ? 1 : f.startsWith('.NETCoreApp') ? 2 : 3;
  const num = (f.match(/[\d.]+/) || ['0'])[0].split('.').map(Number);
  return [order, -(num[0] || 0) * 1000 - (num[1] || 0) * 10 - (num[2] || 0)];
}

/** Package usage restricted to the current scope. */
function scopedPackages() {
  if (!S.server) return [];
  const inScope = (e) => !S.scope || e.projectPath === S.scope;
  return S.server.packages.map((p) => ({ ...p, direct: p.direct.filter(inScope), implicit: p.implicit.filter(inScope) }));
}
function usageOf(id) {
  const p = S.server?.packages.find((x) => x.id.toLowerCase() === id.toLowerCase());
  return p || { id, direct: [], implicit: [] };
}
function statusOf(p) {
  return p.direct.length ? 'direct' : p.implicit.length ? 'implicit' : 'none';
}
function versionsSummary(entries) {
  const all = new Map();
  for (const e of entries) for (const v of e.versions) all.set(normalizeVersion(v), v);
  return [...all.values()].sort((a, b) => compareVersions(b, a));
}

// ---------------------------------------------------------------- shell rendering

function render() {
  const app = $('#app');
  if (S.error && !S.server) {
    app.innerHTML = `<div class="empty-state"><h2>Can't reach the NuGet manager</h2><p>${esc(S.error)}</p><button class="btn" data-action="reload">Retry</button></div>`;
    return;
  }
  if (!S.server) return;
  const shellKey = `${S.tab}|${S.server.hasDotnet}`;
  if (app.dataset.shell !== shellKey) {
    app.dataset.shell = shellKey;
    app.innerHTML = shellHtml();
    if (S.tab === 'packages' && S.server.hasDotnet) {
      const input = $('#q');
      input.value = S.query;
      $('.search').classList.toggle('has-value', !!S.query);
    }
  }
  renderTopbar();
  if (!S.server.hasDotnet) return renderStatus();
  if (S.tab === 'packages') {
    renderFilters();
    renderList();
    renderDetail();
  } else if (S.tab === 'sources') renderSources();
  else if (S.tab === 'log') renderLog();
  renderStatus();
  renderToast();
}

function shellHtml() {
  const tabs = S.server.hasDotnet
    ? ['packages', 'sources', 'log'].map((t) => `<button class="tab ${S.tab === t ? 'active' : ''}" data-action="tab" data-tab="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')
    : '';
  const top = `<header class="topbar"><span class="title">NuGet</span>${tabs}<span class="spacer"></span><span class="root" id="root-label"></span></header>`;
  const status = `<footer class="statusbar" id="status"></footer>`;
  if (!S.server.hasDotnet) {
    return `<div class="shell">${top}<main class="body empty">
      <div class="empty-state">
        <div class="big">${I.nodotnet}</div>
        <h2>No .NET solution or project here</h2>
        <p>NuGet packages are managed per .NET project. No <code>.sln</code>, <code>.slnx</code>, <code>.csproj</code>, <code>.fsproj</code> or <code>.vbproj</code> file was found in</p>
        <p class="path">${esc(S.server.root)}</p>
        <button class="btn" data-action="rescan">${I.reload} Scan again</button>
      </div></main>${status}</div>`;
  }
  const tools = `<nav class="toolstrip">
      <button class="icon-btn" data-action="restore" title="Restore packages (dotnet restore)">${I.restore}</button>
      <button class="icon-btn" data-action="reload" title="Reload projects and feeds">${I.reload}</button>
      <button class="icon-btn" data-action="rescan" title="Scan the folder for solutions again">${I.folder}</button>
    </nav>`;
  if (S.tab === 'packages') {
    return `<div class="shell">${top}<main class="body" id="body">${tools}
      <section class="left">
        <div class="searchrow">
          <label class="search">${I.search}<input id="q" type="text" placeholder="Search packages" autocomplete="off" spellcheck="false"><button class="icon-btn clear" data-action="clear-search" title="Clear">${I.close}</button></label>
          <div class="dropdown" id="solution-dd"></div>
          <div class="dropdown" id="scope-dd"></div>
          <div class="dropdown" id="feeds-dd"></div>
          <label class="check pre"><input type="checkbox" id="pre"><span>Prerelease</span></label>
        </div>
        <div id="banners"></div>
        <div class="list" id="list"></div>
      </section>
      <div class="splitter" id="splitter"></div>
      <section class="right-panel" id="detail"></section>
    </main>${status}</div>`;
  }
  return `<div class="shell">${top}<main class="body single">${tools}<section class="page" id="page"></section></main>${status}</div>`;
}

function renderTopbar() {
  const label = $('#root-label');
  if (!label) return;
  const sol = S.server.solution;
  label.innerHTML = `<bdi>${esc(sol || S.server.root)}</bdi>`;
  label.title = sol || S.server.root;
}

function renderStatus() {
  const el = $('#status');
  if (!el) return;
  const last = S.log.entries[S.log.entries.length - 1];
  if (S.busy) {
    el.innerHTML = `<span class="spin"></span><span>${esc(S.busy)}</span><span class="muted">${esc(last ? last.text : '')}</span>`;
  } else if (S.server?.hasDotnet) {
    const p = S.server.projects;
    const cpm = p.some((x) => x.cpm);
    el.innerHTML = `<span>${p.length} project${p.length === 1 ? '' : 's'}</span><span>·</span><span>${S.server.packages.filter((x) => x.direct.length).length} installed packages</span>${cpm ? '<span>·</span><span>Central Package Management</span>' : ''}`;
  } else el.innerHTML = '';
  document.querySelector('.progress')?.remove();
  if (S.busy) document.body.insertAdjacentHTML('beforeend', '<div class="progress"></div>');
}

function renderToast() {
  document.querySelector('.toast')?.remove();
  if (!S.toast) return;
  const t = S.toast;
  document.body.insertAdjacentHTML(
    'beforeend',
    `<div class="toast ${t.error ? 'error' : ''}"><div class="t-title">${esc(t.title)}</div>${t.lines?.length ? `<ul>${t.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}</div>`,
  );
}
function toast(title, lines = [], error = false, ms = 7000) {
  S.toast = { title, lines, error };
  renderToast();
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    S.toast = null;
    renderToast();
  }, ms);
}

// ---------------------------------------------------------------- filters (solution / scope / feeds)

function renderFilters() {
  const sols = S.server.solutions;
  const solDd = $('#solution-dd');
  if (sols.length > 1) {
    const cur = sols.find((s) => s.path === S.server.solution);
    solDd.innerHTML = `<button class="dropbtn" data-action="menu" data-menu="solution" title="${esc(cur?.path)}"><span>${esc(cur?.name || 'Solution')}</span>${I.updown}</button>${
      S.menu === 'solution'
        ? `<div class="menu"><div class="menu-head">Solution</div>${sols
            .map((s) => `<div class="menu-item ${s.path === S.server.solution ? 'selected' : ''}" data-action="pick-solution" data-path="${esc(s.path)}"><span>${esc(s.name)}</span><span class="sub">${esc(s.path)}</span></div>`)
            .join('')}</div>`
        : ''
    }`;
  } else solDd.innerHTML = '';

  const projects = [...S.server.projects].sort((a, b) => a.name.localeCompare(b.name));
  const scopeName = S.scope ? projects.find((p) => p.path === S.scope)?.name || 'Project' : 'Solution';
  $('#scope-dd').innerHTML = `<button class="dropbtn" data-action="menu" data-menu="scope"><span>${esc(scopeName)}</span>${I.updown}</button>${
    S.menu === 'scope'
      ? `<div class="menu"><div class="menu-item ${!S.scope ? 'selected' : ''}" data-action="pick-scope" data-path="">Whole solution</div><div class="menu-sep"></div>${projects
          .map((p) => `<div class="menu-item ${S.scope === p.path ? 'selected' : ''}" data-action="pick-scope" data-path="${esc(p.path)}">${I.proj(projExt(p.path))}<span>${esc(p.name)}</span></div>`)
          .join('')}</div>`
      : ''
  }`;

  let feedLabel = 'Loading feeds…';
  if (S.feedsError) feedLabel = 'Feeds unavailable';
  else if (S.feeds) {
    const act = activeFeeds();
    const enabled = S.feeds.filter((f) => f.enabled);
    if (!S.selectedFeeds || (act.length === enabled.length && act.every((f) => f.enabled))) feedLabel = 'All enabled feeds';
    else if (!act.length) feedLabel = 'No feeds';
    else feedLabel = act.length === 1 ? act[0].name : `${act[0].name} +${act.length - 1}`;
  }
  $('#feeds-dd').innerHTML = `<button class="dropbtn" data-action="menu" data-menu="feeds" title="${esc(activeFeeds().map((f) => f.name).join(', '))}"><span>${esc(feedLabel)}</span>${I.updown}</button>${
    S.menu === 'feeds' && S.feeds
      ? `<div class="menu right"><div class="menu-head">Search in feeds</div>${S.feeds
          .map(
            (f) => `<label class="menu-item"><input type="checkbox" data-action="toggle-feed" data-feed="${esc(f.name)}" ${activeFeeds().includes(f) ? 'checked' : ''}><span>${esc(f.name)}${f.enabled ? '' : ' <span class="muted">(disabled)</span>'}</span><span class="sub">${esc(f.url)}</span></label>`,
          )
          .join('')}<div class="menu-sep"></div><div class="menu-item" data-action="feeds-enabled">All enabled feeds</div></div>`
      : ''
  }`;
  $('#pre').checked = S.prerelease;

  const unrestored = S.server.projects.filter((p) => !p.restored);
  const banners = [];
  if (unrestored.length) {
    banners.push(
      `<div class="banner"><span>${unrestored.length} project${unrestored.length === 1 ? ' is' : 's are'} not restored, so their implicit packages are unknown.</span><button class="btn small" data-action="restore">Restore</button></div>`,
    );
  }
  if (S.feedsError) banners.push(`<div class="problems">${esc(S.feedsError)}</div>`);
  if (S.search.problems.length) banners.push(`<div class="problems">${S.search.problems.map(esc).join('<br>')}</div>`);
  $('#banners').innerHTML = banners.join('');
}

// ---------------------------------------------------------------- package list

function listModel() {
  const q = S.query.trim().toLowerCase();
  const match = (id) => !q || id.toLowerCase().includes(q);
  const pkgs = scopedPackages();
  const direct = pkgs.filter((p) => p.direct.length && match(p.id)).sort((a, b) => a.id.localeCompare(b.id));
  const implicit = pkgs.filter((p) => !p.direct.length && p.implicit.length && match(p.id)).sort((a, b) => a.id.localeCompare(b.id));
  const known = new Set(pkgs.filter((p) => p.direct.length || p.implicit.length).map((p) => p.id.toLowerCase()));
  const feed = S.search.packages.filter((p) => !known.has(p.id.toLowerCase()));
  const searchInfo = new Map(S.search.packages.map((p) => [p.id.toLowerCase(), p]));
  return { direct, implicit, feed, searchInfo, q };
}

function renderList() {
  const el = $('#list');
  const scroll = el.scrollTop;
  const m = listModel();
  const scopeLabel = S.scope ? 'in Project' : 'in Solution';
  const implicitCollapsed = S.collapsed.implicit && !m.q;
  const sections = [
    section('direct', `Installed Packages ${scopeLabel}`, m.direct, (p) => pkgRow(p, 'direct', m.searchInfo), S.collapsed.direct, m.q ? 'No installed package matches.' : 'No packages installed.'),
    section('implicit', `Implicitly Installed Packages ${scopeLabel}`, m.implicit, (p) => pkgRow(p, 'implicit', m.searchInfo), implicitCollapsed, m.q ? 'No implicit package matches.' : 'No implicit packages.'),
    section(
      'feed',
      m.q ? 'Not Installed — Found in Feeds' : 'Browse Feeds',
      m.feed,
      (p) => feedRow(p),
      S.collapsed.feed,
      S.search.loading ? 'Searching…' : activeFeeds().length ? 'Nothing found.' : 'Select at least one feed.',
      S.search.loading,
    ),
  ];
  el.innerHTML = sections.join('') + (m.feed.length >= S.search.take - 5 && !S.collapsed.feed ? `<div class="more"><button class="btn small" data-action="more">Load more results</button></div>` : '');
  el.scrollTop = scroll;
  requestLatestFor([...m.direct, ...(implicitCollapsed ? [] : m.implicit)].map((p) => p.id));
}

function section(key, title, items, row, collapsed, emptyText, loading = false) {
  return `<div class="section ${collapsed ? 'collapsed' : ''}">
    <div class="section-head" data-action="toggle-section" data-section="${key}">${esc(title)}: <span class="count">${loading ? '…' : items.length}</span><span class="chev">${I.chevUp}</span></div>
    <div class="rows">${items.length ? items.map(row).join('') : `<div class="empty">${esc(emptyText)}</div>`}</div>
  </div>`;
}

function pkgRow(p, status, searchInfo) {
  const entries = status === 'direct' ? p.direct : p.implicit;
  const vers = versionsSummary(entries);
  const shown = vers.slice(0, 3).join(', ') + (vers.length > 3 ? ` +${vers.length - 3}` : '');
  const latest = S.latest.get(p.id.toLowerCase()) ?? searchInfo.get(p.id.toLowerCase())?.latestVersion;
  const newer = latest && vers.length && compareVersions(latest, vers[0]) > 0;
  const feeds = searchInfo.get(p.id.toLowerCase())?.feeds;
  const count = entries.length;
  const verText = status === 'implicit' ? `(${shown})` : shown;
  return `<div class="pkg-row ${S.selected?.toLowerCase() === p.id.toLowerCase() ? 'selected' : ''}" data-action="select" data-id="${esc(p.id)}" title="${esc(`${p.id} — ${status === 'direct' ? 'installed directly' : 'referenced implicitly'} in ${count} project${count === 1 ? '' : 's'}`)}">
    ${I.pkg(status)}
    <span class="name">${esc(p.id)} <span class="meta">• ${esc(verText)}${feeds ? ` • <span class="feed">${esc(feeds.join(', '))}</span>` : ''}</span></span>
    <span class="right">${status === 'direct' ? `<span class="badge direct">${count} proj</span>` : `<span class="badge implicit">implicit</span>`}<span class="latest ${newer ? 'update' : ''}" title="${newer ? 'Newer version available' : 'Latest version'}">${esc(latest || '')}</span></span>
  </div>`;
}

function feedRow(p) {
  return `<div class="pkg-row ${S.selected?.toLowerCase() === p.id.toLowerCase() ? 'selected' : ''}" data-action="select" data-id="${esc(p.id)}" title="${esc(p.description || p.id)}">
    ${I.pkg('none')}
    <span class="name">${esc(p.id)} <span class="meta">• <span class="feed">${esc(p.feeds.join(', '))}</span>${p.owners ? ` • ${esc(p.owners)}` : ''}</span></span>
    <span class="right"><span class="badge none">not used</span><span class="latest">${esc(p.latestVersion)}</span></span>
  </div>`;
}

// ---------------------------------------------------------------- latest versions for installed packages

let latestTimer = null;
function requestLatestFor(ids) {
  const missing = ids.filter((id) => !S.latestRequested.has(id.toLowerCase()));
  if (!missing.length || !S.feeds) return;
  missing.forEach((id) => S.latestRequested.add(id.toLowerCase()));
  clearTimeout(latestTimer);
  const batch = (requestLatestFor.pending = [...(requestLatestFor.pending || []), ...missing]);
  latestTimer = setTimeout(async () => {
    requestLatestFor.pending = [];
    const key = feedParam() + preParam();
    for (let i = 0; i < batch.length; i += 60) {
      try {
        const { latest } = await api('/api/latest', { method: 'POST', body: { ids: batch.slice(i, i + 60), feeds: feedParam(), prerelease: S.prerelease } });
        if (key !== feedParam() + preParam()) return;
        for (const [id, v] of Object.entries(latest)) S.latest.set(id.toLowerCase(), v);
        if (S.tab === 'packages') renderList();
      } catch {
        /* the list just shows no latest version */
      }
    }
  }, 50);
}
function resetLatest() {
  S.latest.clear();
  S.latestRequested.clear();
}

// ---------------------------------------------------------------- search

let searchTimer = null;
function scheduleSearch(delay = 350) {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, delay);
}
async function runSearch() {
  if (!S.feeds) return;
  const seq = ++S.search.seq;
  const term = S.query.trim();
  S.search.loading = true;
  if (S.tab === 'packages') renderList();
  try {
    const r = await api('/api/search', { params: { q: term, feeds: feedParam(), prerelease: preParam(), take: S.search.take } });
    if (seq !== S.search.seq) return;
    Object.assign(S.search, { packages: r.packages, problems: r.problems || [], term });
  } catch (e) {
    if (seq !== S.search.seq) return;
    Object.assign(S.search, { packages: [], problems: [e.message], term });
  } finally {
    if (seq === S.search.seq) {
      S.search.loading = false;
      if (S.tab === 'packages') {
        renderFilters();
        renderList();
      }
    }
  }
}

// ---------------------------------------------------------------- details

async function selectPackage(id, { keepVersion } = {}) {
  const prevVersion = keepVersion && S.detail?.id.toLowerCase() === id.toLowerCase() ? S.detail.version : null;
  const prev = S.detail?.id.toLowerCase() === id.toLowerCase() ? S.detail : null;
  S.selected = id;
  S.detail = { id, versions: null, loading: true, version: prevVersion, metadata: null, problems: [], infoOpen: prev?.infoOpen || false, depsOpen: prev?.depsOpen || false };
  renderList();
  renderDetail();
  const d = S.detail;
  try {
    const r = await api('/api/versions', { params: { id, feeds: feedParam(), prerelease: preParam() } });
    if (S.detail !== d) return;
    // Installed versions that the selected feeds don't have are still offered.
    const usage = usageOf(id);
    const known = new Set(r.versions.map((v) => normalizeVersion(v.version)));
    const extra = versionsSummary([...usage.direct, ...usage.implicit]).filter((v) => !known.has(normalizeVersion(v)));
    // A prerelease that is only missing because Prerelease is off isn't "not in feeds".
    const hiddenPre = (v) => !S.prerelease && isPrerelease(v);
    d.versions = [...r.versions, ...extra.map((v) => ({ version: v, feeds: [], notInFeeds: !hiddenPre(v), hiddenPrerelease: hiddenPre(v) }))].sort((a, b) =>
      compareVersions(b.version, a.version),
    );
    d.problems = r.problems || [];
    if (!d.version || !d.versions.some((v) => normalizeVersion(v.version) === normalizeVersion(d.version))) {
      const fromFeeds = d.versions.filter((v) => !v.notInFeeds && !v.hiddenPrerelease);
      let pick = (S.prerelease ? fromFeeds[0] : fromFeeds.find((v) => !isPrerelease(v.version)))?.version || d.versions[0]?.version || null;
      // Don't propose a downgrade by default when a newer (e.g. prerelease) version is already installed.
      const installedMax = maxVersion(versionsSummary(usage.direct));
      if (installedMax && (!pick || compareVersions(installedMax, pick) > 0)) pick = installedMax;
      d.version = pick;
    }
  } catch (e) {
    if (S.detail !== d) return;
    d.versions = [];
    d.problems = [e.message];
  }
  d.loading = false;
  renderDetail();
  loadMetadata();
}

async function loadMetadata() {
  const d = S.detail;
  if (!d || !d.version) return;
  const version = d.version;
  d.metadata = undefined;
  renderDetail();
  try {
    const r = await api('/api/metadata', { params: { id: d.id, version, feeds: feedParam() } });
    if (S.detail !== d || d.version !== version) return;
    d.metadata = r.metadata;
  } catch {
    if (S.detail !== d) return;
    d.metadata = null;
  }
  renderDetail();
}

function renderDetail() {
  const el = $('#detail');
  if (!el) return;
  const d = S.detail;
  if (!d) {
    el.innerHTML = `<div class="placeholder">Select a package to see its versions, dependencies and the projects that use it.</div>`;
    return;
  }
  const scroll = el.scrollTop;
  const usage = usageOf(d.id);
  const status = statusOf(usage);
  const sel = d.version;
  const searchHit = S.search.packages.find((p) => p.id.toLowerCase() === d.id.toLowerCase());
  const md = d.metadata;
  const projectUrl = md?.projectUrl || searchHit?.projectUrl;

  const statusBadge =
    status === 'direct'
      ? `<span class="badge direct" title="Installed directly">Installed in ${usage.direct.length}</span>${usage.implicit.length ? ` <span class="badge implicit">implicit in ${usage.implicit.length}</span>` : ''}`
      : status === 'implicit'
        ? `<span class="badge implicit">Implicit in ${usage.implicit.length}</span>`
        : `<span class="badge none">Not used</span>`;

  // Version selector and solution-wide actions.
  let versionCtl;
  if (d.loading) versionCtl = `<select class="version-select" disabled><option>Loading versions…</option></select>`;
  else if (!d.versions.length) versionCtl = `<select class="version-select" disabled><option>No versions found in the selected feeds</option></select>`;
  else {
    const installed = new Set(versionsSummary(usage.direct).map(normalizeVersion));
    const implicitV = new Set(versionsSummary(usage.implicit).map(normalizeVersion));
    const latest = d.versions.find((v) => !v.notInFeeds && !v.hiddenPrerelease)?.version;
    versionCtl = `<select class="version-select" id="version">${d.versions
      .map((v) => {
        const n = normalizeVersion(v.version);
        const tags = [];
        if (v.version === latest) tags.push('latest');
        if (installed.has(n)) tags.push('installed');
        else if (implicitV.has(n)) tags.push('implicit');
        if (v.hiddenPrerelease) tags.push('prerelease');
        if (v.notInFeeds) tags.push('not in selected feeds');
        return `<option value="${esc(v.version)}" ${sel && n === normalizeVersion(sel) ? 'selected' : ''}>${esc(v.version)}${tags.length ? `  —  ${tags.join(', ')}` : ''}</option>`;
      })
      .join('')}</select>`;
  }
  const direct = [...usage.direct].sort(byName);
  const toChange = sel ? direct.filter((e) => e.versions.some((v) => compareVersions(v, sel) !== 0)) : [];
  const anyLower = sel && direct.some((e) => compareVersions(maxVersion(e.versions), sel) < 0);
  const updateLabel = !direct.length ? 'Update all' : anyLower ? 'Upgrade all' : toChange.length ? 'Downgrade all' : 'Up to date';
  const selInfo = d.versions?.find((v) => sel && normalizeVersion(v.version) === normalizeVersion(sel));
  const disabled = S.busy ? 'disabled' : '';

  const head = `<div class="detail-head">${I.pkg(status)}<h2 title="${esc(d.id)}">${esc(d.id)}</h2>${statusBadge}${projectUrl ? `<a class="ext" href="${esc(projectUrl)}" target="_blank" rel="noopener noreferrer">Project site ↗</a>` : ''}</div>
    <div class="version-row"><label for="version">Version</label>${versionCtl}
      <button class="btn primary" data-action="update-all" ${!toChange.length || !sel || S.busy ? 'disabled' : ''} title="${esc(toChange.length ? `Set ${sel} in: ${toChange.map((e) => e.project).join(', ')}` : 'Every project that installs this package directly already uses this version')}">${anyLower ? I.up : toChange.length ? I.down : I.ok} ${updateLabel}${toChange.length ? ` (${toChange.length})` : ''}</button>
      <button class="btn danger" data-action="remove-all" ${!direct.length || disabled ? 'disabled' : ''} title="${esc(direct.length ? `Remove from: ${direct.map((e) => e.project).join(', ')}` : 'Not installed directly anywhere')}">${I.trash} Remove all${direct.length ? ` (${direct.length})` : ''}</button>
      ${selInfo ? `<span class="feeds">${selInfo.hiddenPrerelease ? 'Installed prerelease version (turn on Prerelease to see other prereleases)' : selInfo.notInFeeds ? 'Installed version, not available in the selected feeds' : `From ${esc(selInfo.feeds.join(', '))}`}</span>` : ''}
    </div>
    ${d.problems.length ? `<div class="problems">${d.problems.map(esc).join('<br>')}</div>` : ''}`;

  // Info.
  const description = md?.description || searchHit?.description || '';
  const info = `<div class="collapsible ${d.infoOpen ? 'open' : ''}">
    <div class="collapsible-head" data-action="toggle-info"><span class="chev">${I.chevRight}</span><b>Info</b><span class="summary">${esc(description || (md === undefined ? 'Loading…' : ''))}</span></div>
    <div class="collapsible-body">${description ? `<p class="desc">${esc(description)}</p>` : ''}
      <dl class="kv">
        ${md?.authors ? `<dt>Authors</dt><dd>${esc(md.authors)}</dd>` : searchHit?.owners ? `<dt>Owners</dt><dd>${esc(searchHit.owners)}</dd>` : ''}
        ${md?.license ? `<dt>License</dt><dd>${/^https?:/.test(md.license) ? `<a href="${esc(md.license)}" target="_blank" rel="noopener noreferrer">${esc(md.license)}</a>` : esc(md.license)}</dd>` : ''}
        ${projectUrl ? `<dt>Project</dt><dd><a href="${esc(projectUrl)}" target="_blank" rel="noopener noreferrer">${esc(projectUrl)}</a></dd>` : ''}
        ${md?.tags ? `<dt>Tags</dt><dd>${esc(md.tags)}</dd>` : ''}
        ${searchHit?.totalDownloads ? `<dt>Downloads</dt><dd>${searchHit.totalDownloads.toLocaleString()}</dd>` : ''}
      </dl></div></div>`;

  // Frameworks and dependencies.
  let depsSummary;
  let depsBody;
  if (md === undefined) {
    depsSummary = 'Loading…';
    depsBody = '';
  } else if (!md) {
    depsSummary = 'Unavailable';
    depsBody = `<div class="muted">The package metadata couldn't be read from the local cache or the selected feeds.</div>`;
  } else {
    const groups = [...md.groups].sort((a, b) => {
      const ka = tfmSortKey(a.tfm);
      const kb = tfmSortKey(b.tfm);
      return ka[0] - kb[0] || ka[1] - kb[1];
    });
    depsSummary = groups.length ? groups.map((g) => fmtTfm(g.tfm)).join(', ') : 'No dependencies';
    depsBody = groups
      .map(
        (g) => `<div class="tfm-group"><div class="tfm">${esc(fmtTfm(g.tfm))}</div>${
          g.dependencies.length
            ? `<ul>${g.dependencies.map((x) => `<li><span class="dep-link" data-action="select" data-id="${esc(x.id)}">${esc(x.id)}</span><span class="range">${esc(x.range)}</span></li>`).join('')}</ul>`
            : '<div class="nodeps">No dependencies</div>'
        }</div>`,
      )
      .join('');
  }
  const deps = `<div class="collapsible ${d.depsOpen ? 'open' : ''}">
    <div class="collapsible-head" data-action="toggle-deps"><span class="chev">${I.chevRight}</span><b>Frameworks and Dependencies</b><span class="summary">${esc(depsSummary)}</span></div>
    <div class="collapsible-body">${depsBody}</div></div>`;

  el.innerHTML = head + info + deps + projectsHtml(usage, sel);
  el.scrollTop = scroll;
}

function projectsHtml(usage, sel) {
  const directPaths = new Map(usage.direct.map((e) => [e.projectPath, e]));
  const implicitPaths = new Map(usage.implicit.map((e) => [e.projectPath, e]));
  const all = [...S.server.projects].sort((a, b) => a.name.localeCompare(b.name));
  const direct = all.filter((p) => directPaths.has(p.path));
  const implicit = all.filter((p) => !directPaths.has(p.path) && implicitPaths.has(p.path));
  const none = all.filter((p) => !directPaths.has(p.path) && !implicitPaths.has(p.path));
  const rows = [
    ...direct.map((p) => projectRow(p, 'direct', directPaths.get(p.path), sel)),
    ...implicit.map((p) => projectRow(p, 'implicit', implicitPaths.get(p.path), sel)),
    ...none.map((p) => projectRow(p, 'none', null, sel)),
  ];
  return `<div class="projects"><div class="proj-head"><span>Projects</span><span>${direct.length} direct · ${implicit.length} implicit · ${none.length} not using</span></div>${rows.join('')}</div>`;
}

function projectRow(p, kind, entry, sel) {
  const vers = entry ? [...entry.versions].sort((a, b) => compareVersions(b, a)) : [];
  let verHtml = '<span class="ver none">—</span>';
  if (kind === 'direct') {
    const override = entry.versionOverride ? ' <span class="badge override" title="VersionOverride in the project file">override</span>' : '';
    verHtml = `<span class="ver direct" title="${esc(entry.requested ? `Requested ${entry.requested}` : '')}">${esc(vers.join(', ') || '?')}${override}</span>`;
  } else if (kind === 'implicit') {
    verHtml = `<span class="ver implicit" data-chains="${esc(p.path)}">(${esc(vers.join(', '))})</span>`;
  }
  const disabled = !sel || S.busy ? 'disabled' : '';
  let action;
  if (kind === 'direct') {
    const cur = vers[0];
    const c = sel ? compareVersions(sel, cur) : 0;
    const multi = vers.length > 1;
    if (c > 0 || (multi && sel)) action = `<button class="act upgrade" data-action="install" data-project="${esc(p.path)}" ${disabled} title="Upgrade ${esc(p.name)} from ${esc(cur)} to ${esc(sel)}">${I.up}</button>`;
    else if (c < 0) action = `<button class="act downgrade" data-action="install" data-project="${esc(p.path)}" ${disabled} title="Downgrade ${esc(p.name)} from ${esc(cur)} to ${esc(sel)}">${I.down}</button>`;
    else action = `<button class="act current" disabled title="${esc(p.name)} already uses ${esc(cur)}">${I.ok}</button>`;
    action = `<button class="act remove" data-action="remove" data-project="${esc(p.path)}" ${S.busy ? 'disabled' : ''} title="Remove from ${esc(p.name)}">${I.minus}</button>` + action;
  } else {
    let hint = `Install ${sel || ''} in ${p.name}`;
    if (kind === 'implicit' && sel) {
      const c = compareVersions(sel, vers[0]);
      hint += ` (now ${vers[0]} implicitly${c > 0 ? ' — upgrade' : c < 0 ? ' — downgrade' : ''})`;
    }
    action = `<button class="act install" data-action="install" data-project="${esc(p.path)}" ${disabled} title="${esc(hint)}">${I.plus}</button>`;
  }
  const scoped = S.scope === p.path ? ' scoped' : '';
  const tfm = p.tfms?.length > 1 ? ` <span class="muted">${esc(p.tfms.join(', '))}</span>` : '';
  return `<div class="proj-row${scoped}">${I.proj(projExt(p.path))}<span class="pname" title="${esc(p.path)}"><span>${esc(p.name)}</span>${tfm}</span>${verHtml}<span class="actions">${action}</span></div>`;
}

// ---------------------------------------------------------------- dependency chain tooltip

function showChains(target) {
  const projectPath = target.dataset.chains;
  const usage = usageOf(S.detail.id);
  const entry = usage.implicit.find((e) => e.projectPath === projectPath);
  if (!entry) return;
  const multiTfm = new Set(entry.chains.map((c) => c.tfm)).size > 1;
  const chains = entry.chains
    .map((c) => {
      const steps = c.steps
        .map((s, i) => {
          const last = i === c.steps.length - 1;
          if (s.kind === 'root') return `<span class="step-root">${esc(s.name)}</span>`;
          if (s.kind === 'project') return `<span class="step-project" title="project reference">${esc(s.name)}</span>`;
          return `<span class="${last ? 'step-target' : ''}">${esc(s.name)}</span> <span class="step-version">${esc(s.version)}</span>`;
        })
        .join('<span class="arrow">→</span>');
      return `<div class="chain">${steps}${multiTfm ? `<span class="tfm">${esc(c.tfm)}</span>` : ''}</div>`;
    })
    .join('');
  const tt = $('#tooltip');
  tt.innerHTML = `<div class="tt-title">Referenced implicitly through</div>${chains || '<div class="muted">Unknown</div>'}${entry.chains.length >= 6 ? '<div class="muted">Showing the shortest paths only.</div>' : ''}`;
  tt.hidden = false;
  const r = target.getBoundingClientRect();
  const tw = tt.offsetWidth;
  const th = tt.offsetHeight;
  let left = Math.min(r.left, window.innerWidth - tw - 8);
  let top = r.bottom + 6;
  if (top + th > window.innerHeight - 8) top = r.top - th - 6;
  tt.style.left = `${Math.max(8, left)}px`;
  tt.style.top = `${Math.max(8, top)}px`;
}
function hideTooltip() {
  $('#tooltip').hidden = true;
}

// ---------------------------------------------------------------- sources / log pages

function renderSources() {
  const el = $('#page');
  if (!S.feeds) {
    el.innerHTML = `<h3>Package sources</h3><div class="muted">${esc(S.feedsError || 'Loading…')}</div>`;
    return;
  }
  el.innerHTML = `<h3>Package sources</h3>
    <table class="table"><thead><tr><th>Name</th><th>Source</th><th>State</th><th>Use in search</th></tr></thead><tbody>${S.feeds
      .map(
        (f) => `<tr><td>${esc(f.name)}</td><td class="url">${esc(f.url)}</td><td>${f.enabled ? '<span class="badge direct">enabled</span>' : '<span class="badge none">disabled</span>'}${f.local ? ' <span class="badge none">local</span>' : ''}</td>
        <td><label class="check"><input type="checkbox" data-action="toggle-feed" data-feed="${esc(f.name)}" ${activeFeeds().includes(f) ? 'checked' : ''}></label></td></tr>`,
      )
      .join('')}</tbody></table>
    <div class="hint">Sources come from the NuGet.Config files that apply to <code>${esc(S.server.solution || S.server.root)}</code> (as reported by <code>dotnet nuget list source</code>). Add or enable feeds with <code>dotnet nuget add source</code> / <code>dotnet nuget enable source</code> or by editing NuGet.Config, then press Reload.</div>`;
}

function renderLog() {
  const el = $('#page');
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 20;
  el.innerHTML = `<h3>Log</h3><div class="log">${
    S.log.entries.length
      ? S.log.entries.map((e) => `<div class="l-${e.kind}"><span class="l-time">${esc(e.time.slice(11, 19))}</span>${esc(e.text)}</div>`).join('')
      : '<span class="muted">Nothing yet. Package changes and restores are logged here.</span>'
  }</div>`;
  if (atBottom) el.scrollTop = el.scrollHeight;
}

async function pollLog() {
  try {
    const r = await api('/api/log', { params: { since: S.log.seq } });
    if (r.entries.length) {
      S.log.entries.push(...r.entries);
      if (S.log.entries.length > 3000) S.log.entries.splice(0, S.log.entries.length - 3000);
    }
    S.log.seq = r.seq;
    if (S.tab === 'log') renderLog();
    renderStatus();
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------- loading

async function loadState() {
  try {
    S.server = await api('/api/state');
    S.error = null;
  } catch (e) {
    S.error = e.message;
  }
  if (S.scope && !S.server?.projects?.some((p) => p.path === S.scope)) S.scope = '';
}

async function loadFeeds(refresh) {
  try {
    const r = await api('/api/feeds', { params: refresh ? { refresh: '1' } : {} });
    S.feeds = r.feeds;
    S.feedsError = null;
    if (S.selectedFeeds) {
      const names = new Set(S.feeds.map((f) => f.name));
      S.selectedFeeds = new Set([...S.selectedFeeds].filter((n) => names.has(n)));
    }
  } catch (e) {
    S.feeds = [];
    S.feedsError = `Couldn't read package sources: ${e.message}`;
  }
}

async function reloadAll({ refreshFeeds = false } = {}) {
  await loadState();
  if (!S.server) return render();
  if (!S.server.hasDotnet) return render();
  render();
  await loadFeeds(refreshFeeds);
  resetLatest();
  render();
  scheduleSearch(0);
  if (S.selected) selectPackage(S.selected, { keepVersion: true });
}

// ---------------------------------------------------------------- mutations

async function apply(title, ops) {
  if (S.busy) return;
  S.busy = title;
  const poll = setInterval(pollLog, 700);
  render();
  try {
    const r = await api('/api/apply', { method: 'POST', body: { title, ops } });
    const lines = [...r.notes];
    if (r.changed.length) lines.push(`Edited ${r.changed.join(', ')}`);
    if (!r.restored) lines.push('dotnet restore reported errors — see the Log tab.');
    toast(r.changed.length ? `${title}: done` : `${title}: nothing to change`, lines, !r.restored, r.notes.length ? 12000 : 6000);
  } catch (e) {
    toast(`${title} failed`, [e.message], true, 12000);
  } finally {
    clearInterval(poll);
    S.busy = null;
    await pollLog();
    await loadState();
    render();
    if (S.selected) selectPackage(S.selected, { keepVersion: true });
  }
}

async function restore() {
  if (S.busy) return;
  S.busy = 'Restoring packages';
  const poll = setInterval(pollLog, 700);
  render();
  try {
    const r = await api('/api/restore', { method: 'POST' });
    toast(r.restored ? 'Restore finished' : 'Restore failed', r.restored ? [] : ['See the Log tab for details.'], !r.restored);
  } catch (e) {
    toast('Restore failed', [e.message], true);
  } finally {
    clearInterval(poll);
    S.busy = null;
    await pollLog();
    await loadState();
    render();
    if (S.selected) selectPackage(S.selected, { keepVersion: true });
  }
}

function projectByPath(path) {
  return S.server.projects.find((p) => p.path === path);
}

// ---------------------------------------------------------------- events

document.addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-action]');
  if (!ev.target.closest('.dropdown') && S.menu) {
    S.menu = null;
    if (S.tab === 'packages') renderFilters();
  }
  if (!t) return;
  const a = t.dataset.action;
  const d = S.detail;
  switch (a) {
    case 'tab':
      S.tab = t.dataset.tab;
      S.menu = null;
      render();
      if (S.tab === 'log') pollLog();
      break;
    case 'menu':
      S.menu = S.menu === t.dataset.menu ? null : t.dataset.menu;
      renderFilters();
      break;
    case 'pick-solution':
      S.menu = null;
      api('/api/solution', { method: 'POST', body: { path: t.dataset.path } }).then(() => {
        S.scope = '';
        S.selected = null;
        S.detail = null;
        reloadAll({ refreshFeeds: true });
      });
      break;
    case 'pick-scope':
      S.scope = t.dataset.path;
      S.menu = null;
      renderFilters();
      renderList();
      renderDetail();
      break;
    case 'toggle-feed':
      return; // handled by 'change'
    case 'feeds-enabled':
      S.selectedFeeds = null;
      S.menu = null;
      feedsChanged();
      break;
    case 'clear-search':
      ev.preventDefault();
      $('#q').value = '';
      onQuery('');
      $('#q').focus();
      break;
    case 'toggle-section': {
      const key = t.dataset.section;
      const m = listModel();
      const current = key === 'implicit' ? S.collapsed.implicit && !m.q : S.collapsed[key];
      S.collapsed[key] = !current;
      savePrefs();
      renderList();
      break;
    }
    case 'select':
      selectPackage(t.dataset.id);
      break;
    case 'more':
      S.search.take += 40;
      runSearch();
      break;
    case 'toggle-info':
      d.infoOpen = !d.infoOpen;
      renderDetail();
      break;
    case 'toggle-deps':
      d.depsOpen = !d.depsOpen;
      renderDetail();
      break;
    case 'install': {
      const p = projectByPath(t.dataset.project);
      const usage = usageOf(d.id);
      const isDirect = usage.direct.some((e) => e.projectPath === p.path);
      const implicitEntry = usage.implicit.find((e) => e.projectPath === p.path);
      if (implicitEntry && compareVersions(d.version, maxVersion(implicitEntry.versions)) < 0) {
        const msg = `${p.name} already gets ${d.id} ${maxVersion(implicitEntry.versions)} through its dependencies. Installing the lower ${d.version} directly is a downgrade, and restore will likely fail with NU1605.\n\nInstall anyway?`;
        if (!confirm(msg)) return;
      }
      apply(`${isDirect ? 'Update' : 'Install'} ${d.id} ${d.version} in ${p.name}`, [{ kind: 'install', id: d.id, version: d.version, projects: [p.path] }]);
      break;
    }
    case 'remove': {
      const p = projectByPath(t.dataset.project);
      apply(`Remove ${d.id} from ${p.name}`, [{ kind: 'remove', id: d.id, projects: [p.path] }]);
      break;
    }
    case 'update-all': {
      const direct = usageOf(d.id).direct;
      // All direct projects go in one operation so a central version moves instead of being overridden.
      apply(`Update ${d.id} to ${d.version}`, [{ kind: 'install', id: d.id, version: d.version, projects: direct.map((e) => e.projectPath) }]);
      break;
    }
    case 'remove-all': {
      const direct = usageOf(d.id).direct;
      if (!confirm(`Remove ${d.id} from ${direct.length} project${direct.length === 1 ? '' : 's'}?\n\n${direct.map((e) => e.project).join('\n')}`)) return;
      apply(`Remove ${d.id} from all projects`, [{ kind: 'remove', id: d.id, projects: direct.map((e) => e.projectPath) }]);
      break;
    }
    case 'restore':
      restore();
      break;
    case 'reload':
      reloadAll({ refreshFeeds: true });
      break;
    case 'rescan':
      api('/api/rescan', { method: 'POST' }).then(() => {
        $('#app').dataset.shell = '';
        reloadAll({ refreshFeeds: true });
      });
      break;
  }
});

document.addEventListener('change', (ev) => {
  const t = ev.target;
  if (t.id === 'pre') {
    S.prerelease = t.checked;
    feedsChanged();
  } else if (t.id === 'version') {
    S.detail.version = t.value;
    renderDetail();
    loadMetadata();
  } else if (t.dataset.action === 'toggle-feed') {
    const set = new Set(activeFeeds().map((f) => f.name));
    if (t.checked) set.add(t.dataset.feed);
    else set.delete(t.dataset.feed);
    S.selectedFeeds = set;
    feedsChanged();
  }
});

function feedsChanged() {
  savePrefs();
  resetLatest();
  S.search.take = 40;
  render();
  scheduleSearch(0);
  if (S.selected) selectPackage(S.selected, { keepVersion: true });
}

function onQuery(value) {
  S.query = value;
  S.search.take = 40;
  $('.search').classList.toggle('has-value', !!value);
  renderList();
  scheduleSearch();
}

document.addEventListener('input', (ev) => {
  if (ev.target.id === 'q') onQuery(ev.target.value);
});

document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    if (S.menu) {
      S.menu = null;
      renderFilters();
    } else if (ev.target.id === 'q' && S.query) {
      ev.target.value = '';
      onQuery('');
    }
    return;
  }
  if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && S.tab === 'packages' && (ev.target.id === 'q' || ev.target === document.body)) {
    const rows = [...document.querySelectorAll('#list .section:not(.collapsed) .pkg-row')];
    if (!rows.length) return;
    ev.preventDefault();
    let i = rows.findIndex((r) => r.classList.contains('selected'));
    i = ev.key === 'ArrowDown' ? Math.min(rows.length - 1, i + 1) : Math.max(0, i - 1);
    selectPackage(rows[i].dataset.id);
    requestAnimationFrame(() => $('#list .pkg-row.selected')?.scrollIntoView({ block: 'nearest' }));
  }
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'f' && S.tab === 'packages') {
    ev.preventDefault();
    $('#q')?.focus();
    $('#q')?.select();
  }
});

document.addEventListener('mouseover', (ev) => {
  const t = ev.target.closest('[data-chains]');
  if (t) showChains(t);
});
document.addEventListener('mouseout', (ev) => {
  if (ev.target.closest('[data-chains]')) hideTooltip();
});

// Resizable split between the list and the details.
document.addEventListener('pointerdown', (ev) => {
  if (ev.target.id !== 'splitter') return;
  const body = $('#body');
  const startX = ev.clientX;
  const left = $('.left').getBoundingClientRect().width;
  const move = (e) => {
    const w = Math.max(320, Math.min(window.innerWidth - 460, left + e.clientX - startX));
    body.style.gridTemplateColumns = `40px ${w}px 6px minmax(420px, 1fr)`;
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
});

// Keeps the server alive while the window is open (it exits after a long idle period).
setInterval(() => api('/api/ping').catch(() => {}), 60000);

// ---------------------------------------------------------------- boot

(async () => {
  await loadState();
  if (S.server) loadPrefs();
  await reloadAll();
  pollLog();
})();
