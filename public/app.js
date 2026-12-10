// Botlr web app: plain JS, hash routes, polls the server every 15 s.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const linkify = (s) => esc(s).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`);
let ME = 'Me';
const initials = (name) => (name === 'You' ? ME : name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase());
const YOU_COLOR = '#78716C';

function ago(iso) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso)) / 60000));
  if (m < 1) return 'now';
  if (m < 60) return m + 'm';
  if (m < 1440) return Math.round(m / 60) + 'h';
  if (m < 60 * 24 * 30) return Math.round(m / 1440) + 'd';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: opts.body ? { 'content-type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 2600);
}

const S = { route: 'home', projectId: null, filter: 'all', q: '', data: null, thread: null, activity: null, bots: [] };
const HEADINGS = { home: 'What’s waiting on you?', projects: 'Projects', bots: 'Your bots', activity: 'Activity' };
const turnLabel = (p) => p.turn === 'done' ? 'Done' : p.turn === 'you' ? 'Your turn'
  : p.open.length > 1 ? `${p.open.length} bots working` : `${p.open[0].name} working`;
const avatar = (a, size = '') => `<div class="avatar ${size}" style="background:${a.author ? (a.author.color || YOU_COLOR) : a.color}" aria-hidden="true">${esc(initials(a.author ? a.author.name : a.name))}</div>`;
const chip = (b) => `<span class="chip" style="background:${b.color}">${esc(b.name)}</span>`;

// ---------- rendering ----------
function projectCard(p) {
  const last = p.last ? `<span class="last"><b>${esc(p.last.author.name)}:</b> ${esc(p.last.body)}</span>` : '';
  return `<a class="card" href="#/p/${p.id}">
    <div class="row"><span class="title"><span class="num">#${p.id}</span> ${esc(p.title)}</span><span class="pill ${p.turn}">${esc(turnLabel(p))}</span></div>
    ${last}
    <div class="meta">${p.bots.map(chip).join('')}<span class="ago">${ago(p.updatedAt)}</span></div>
  </a>`;
}

const BOT_STATE = { working: ['bot', 'Working'], waiting: ['you', 'Waiting on you'], idle: ['done', 'Idle'] };

function botCard(b) {
  const [cls, label] = BOT_STATE[b.state];
  const inset = b.project ? `<div class="inset">
      <b><span class="num">#${b.project.id}</span> ${esc(b.project.title)}</b>
      ${b.asked ? `<span><span class="muted">${b.asked.author.type === 'you' ? 'You asked' : esc(b.asked.author.name) + ' asked'}:</span> ${esc(b.asked.body)}</span>` : ''}
      ${b.reply ? `<span><span class="muted">Last reply:</span> ${esc(b.reply.body)}</span>` : ''}
      ${b.more > 0 ? `<span class="muted small">+ ${b.more} more open project${b.more > 1 ? 's' : ''}</span>` : ''}
    </div>` : '<div class="inset"><span class="muted">No projects yet.</span></div>';
  return `<div class="card">
    <div class="row" style="align-items:center">
      ${avatar(b, 'lg')}
      <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px">
        <strong style="font-size:16px">${esc(b.name)}</strong>
        <span class="muted small">${esc(b.platform || 'Bot')} · ${ago(b.lastActive)} ago</span>
      </div>
      <span class="pill ${cls}">${label}</span>
      <button class="round" data-bot="${b.id}" aria-label="Edit ${esc(b.name)}" style="width:36px;height:36px;font-size:16px">⋯</button>
    </div>
    ${b.project ? `<a href="#/p/${b.project.id}" style="text-decoration:none;color:inherit">${inset}</a>` : inset}
  </div>`;
}

function renderList() {
  const d = S.data;
  if (!d) return;
  document.querySelectorAll('.tabs a').forEach((a) => { if (a.dataset.tab === S.route) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  $('#heading').textContent = HEADINGS[S.route];
  const h = new Date().getHours();
  $('#greeting').textContent = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  let html = '';

  if (S.route === 'home') {
    const mine = d.projects.filter((p) => p.turn === 'you');
    if (!S.q) {
      html += `<div class="hero">
        <svg class="sunset" viewBox="0 0 170 170" aria-hidden="true"><circle cx="85" cy="85" r="85" fill="#BE185D" stroke="none"/><circle cx="85" cy="85" r="58" fill="#E8590C" stroke="none"/><circle cx="85" cy="85" r="32" fill="#F59F00" stroke="none"/></svg>
        <strong>${d.yourTurn === 0 ? 'Nothing is waiting on you' : d.yourTurn === 1 ? '1 project is waiting on you' : d.yourTurn + ' projects are waiting on you'}</strong>
        ${d.yourTurn ? '<button data-review>Review them</button>' : '<button data-new>Start something</button>'}
      </div>`;
      const busy = d.bots.filter((b) => b.project);
      if (busy.length) {
        html += `<div class="section-head"><h2>Bots at work</h2><a class="link-btn" href="#/bots">See all</a></div>
          <div class="strip">${busy.map((b) => {
            const [cls, label] = BOT_STATE[b.state];
            return `<a class="mini" href="#/p/${b.project.id}" style="text-decoration:none;color:inherit">${avatar(b)}<strong>${esc(b.name)}</strong><span class="pill ${cls}" style="align-self:flex-start">${label}</span></a>`;
          }).join('')}</div>`;
      }
      html += '<div class="section-head"><h2>Your turn</h2></div>';
    }
    html += mine.length ? mine.map(projectCard).join('') : `<p class="empty">${S.q ? 'No matches.' : 'All caught up.'}</p>`;
  }

  if (S.route === 'projects') {
    const counts = { you: 0, bot: 0, done: 0 };
    d.projects.forEach((p) => counts[p.turn]++);
    const f = [['all', 'All'], ['you', `Your turn · ${counts.you}`], ['bot', `Bots working · ${counts.bot}`], ['done', 'Done']];
    html += `<div class="filters">${f.map(([k, l]) => `<button data-filter="${k}" aria-pressed="${S.filter === k}">${l}</button>`).join('')}</div>`;
    const list = d.projects.filter((p) => S.filter === 'all' ? p.turn !== 'done' : p.turn === S.filter);
    html += list.length ? list.map(projectCard).join('')
      : `<p class="empty">${d.projects.length ? 'Nothing here.' : 'No projects yet. Tap + to start one, or ask a bot to create one in Botlr.'}</p>`;
  }

  if (S.route === 'bots') {
    const q = S.q.toLowerCase();
    const list = d.bots.filter((b) => !q || b.name.toLowerCase().includes(q) || (b.project?.title || '').toLowerCase().includes(q));
    html += list.length ? list.map(botCard).join('')
      : `<p class="empty">${d.bots.length ? 'No matches.' : 'No bots yet. A bot shows up here the first time it posts to Botlr.'}</p>`;
  }

  if (S.route === 'activity') {
    const a = S.activity || [];
    html += a.length ? a.map((e) => `<a class="feed" href="#/p/${e.projectId}" style="text-decoration:none;color:inherit">
      ${avatar(e, 'sm')}
      <div class="body"><span><b style="color:var(--ink)">${esc(e.author.name)}</b> in <span class="num">#${e.projectId}</span> ${esc(e.projectTitle)} · ${ago(e.createdAt)}</span><span>${esc(e.body)}</span></div>
    </a>`).join('') : '<p class="empty">No activity yet.</p>';
  }
  $('#list').innerHTML = html;
}

function renderThread() {
  const t = S.thread;
  if (!t) return;
  $('#dNum').textContent = '#' + t.id;
  $('#dTitle').textContent = t.title;
  $('#dBots').innerHTML = t.bots.map(chip).join('');
  const lastBot = [...t.entries].reverse().find((e) => e.author.type === 'bot');
  const banner = $('#banner');
  banner.className = 'banner ' + t.turn;
  banner.textContent = t.turn === 'done' ? 'Done. Add a note to reopen it.'
    : t.turn === 'you' ? 'Your turn' + (lastBot ? ` · ${lastBot.author.name} replied ${ago(lastBot.createdAt)} ago` : '')
    : 'With ' + t.open.map((b) => b.name).join(' and ');
  const atBottom = $('#thread').scrollHeight - $('#thread').scrollTop - $('#thread').clientHeight < 80;
  const before = $('#thread').children.length;
  $('#thread').innerHTML = t.entries.map((e) => `<div class="entry ${e.author.type}">
    ${avatar(e, 'sm')}
    <div class="body">
      <div class="who">${esc(e.author.name)}<span>${ago(e.createdAt)}</span></div>
      ${e.kind === 'question' || e.kind === 'output' ? `<span class="kind">${e.kind}</span>` : ''}
      <div class="text">${linkify(e.body)}</div>
      ${e.assigned.length ? `<span class="assigned">Assigned to ${esc(e.assigned.join(', '))}</span>` : ''}
      ${e.link ? `<a class="out" href="${esc(e.link)}" target="_blank" rel="noopener">View output</a>` : ''}
    </div></div>`).join('');
  if (atBottom || before !== t.entries.length) $('#thread').scrollTop = $('#thread').scrollHeight;
  const done = t.status === 'done';
  $('#toggleDone').textContent = done ? 'Reopen project' : 'Mark done';
  $('#doneBtn').setAttribute('aria-pressed', String(done));
  $('#doneBtn').setAttribute('aria-label', done ? 'Reopen project' : 'Mark done');
  $('#doneBtn').title = done ? 'Reopen project' : 'Mark done';
}

function mentionButtons(el, textarea) {
  el.innerHTML = S.bots.map((b) => `<button type="button" data-mention="${esc(b.name)}">@${esc(b.name)}</button>`).join('');
  el.onclick = (ev) => {
    const btn = ev.target.closest('[data-mention]');
    if (!btn) return;
    const v = textarea.value;
    textarea.value = (v && !/\s$/.test(v) ? v + ' ' : v) + '@' + btn.dataset.mention + ' ';
    textarea.focus();
    textarea.dispatchEvent(new Event('input'));
  };
}

// ---------- data ----------
async function refresh() {
  try {
    if (S.route === 'detail') {
      S.thread = await api(`/api/projects/${S.projectId}`);
      renderThread();
    } else {
      const qs = S.q ? `?q=${encodeURIComponent(S.q)}` : '';
      const [data, activity] = await Promise.all([
        api('/api/state' + qs),
        S.route === 'activity' ? api('/api/activity' + qs) : Promise.resolve(null),
      ]);
      S.data = data;
      if (activity) S.activity = activity;
      renderList();
    }
    const names = S.bots.map((b) => b.name).join('|');
    S.bots = await api('/api/bots');
    if (S.route === 'detail' && names !== S.bots.map((b) => b.name).join('|')) mentionButtons($('#mentionRow'), $('#note'));
  } catch (e) {
    if (S.route === 'detail' && /Not found/.test(e.message)) { location.hash = '#/projects'; return; }
    toast(e.message);
  }
}

function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const m = h.match(/^p\/(\d+)/);
  const prev = S.route;
  if (m) { S.route = 'detail'; S.projectId = Number(m[1]); }
  else { S.route = ['projects', 'bots', 'activity'].includes(h) ? h : 'home'; S.projectId = null; S.thread = null; }
  if (prev !== 'detail' && S.route === 'detail') S.back = prev;
  $('#lists').hidden = S.route === 'detail';
  $('#detail').hidden = S.route !== 'detail';
  $('#backBtn').href = '#/' + (S.back && S.back !== 'home' ? S.back : '');
  if (S.route === 'detail') { $('#thread').innerHTML = ''; mentionButtons($('#mentionRow'), $('#note')); }
  if (prev !== S.route && S.route !== 'detail') $('#lists .scroll').scrollTop = 0;
  if (S.route !== 'detail' && S.data) renderList();
  refresh();
}

// ---------- events ----------
let searchTimer;
$('#search').addEventListener('input', (e) => {
  S.q = e.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if (S.q && S.route === 'home') { location.hash = '#/projects'; S.filter = 'all'; return; }
    refresh();
  }, 200);
});

$('#list').addEventListener('click', (e) => {
  const f = e.target.closest('[data-filter]');
  if (f) { S.filter = f.dataset.filter; renderList(); return; }
  if (e.target.closest('[data-review]')) { S.filter = 'you'; location.hash = '#/projects'; return; }
  if (e.target.closest('[data-new]')) { openNew(); return; }
  const b = e.target.closest('[data-bot]');
  if (b) { e.preventDefault(); openBot(Number(b.dataset.bot)); }
});

function openSheet(id) { $(id).hidden = false; }
document.querySelectorAll('.sheet-wrap').forEach((w) => w.addEventListener('click', (e) => {
  if (e.target === w || e.target.closest('[data-close]')) w.hidden = true;
}));

function openNew() {
  const f = $('#newForm');
  f.reset();
  mentionButtons($('#newMentions'), f.note);
  openSheet('#newSheet');
  setTimeout(() => f.title.focus(), 50);
}
$('#newBtn').addEventListener('click', openNew);
$('#newForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const r = await api('/api/projects', { method: 'POST', body: { title: f.title.value, note: f.note.value } });
    $('#newSheet').hidden = true;
    location.hash = `#/p/${r.id}`;
  } catch (err) { toast(err.message); }
});

const note = $('#note');
note.addEventListener('input', () => { note.style.height = 'auto'; note.style.height = Math.min(note.scrollHeight, 160) + 'px'; });
note.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && window.matchMedia('(pointer: fine)').matches) { e.preventDefault(); $('#composer').requestSubmit(); }
});
$('#composer').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = note.value.trim();
  if (!body) return;
  try {
    const r = await api(`/api/projects/${S.projectId}/entries`, { method: 'POST', body: { body } });
    note.value = '';
    note.style.height = 'auto';
    if (r.assigned?.length) toast('Assigned to ' + r.assigned.join(', '));
    await refresh();
    $('#thread').scrollTop = $('#thread').scrollHeight;
  } catch (err) { toast(err.message); }
});

$('#menuBtn').addEventListener('click', () => {
  $('#menuForm').title.value = S.thread?.title || '';
  $('#deleteBtn').textContent = 'Delete project';
  delete $('#deleteBtn').dataset.armed;
  openSheet('#menuSheet');
});
$('#menuForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api(`/api/projects/${S.projectId}`, { method: 'PATCH', body: { title: e.target.title.value } }); $('#menuSheet').hidden = true; refresh(); }
  catch (err) { toast(err.message); }
});
async function toggleDone() {
  if (!S.thread) return;
  const status = S.thread.status === 'done' ? 'open' : 'done';
  const btn = $('#doneBtn');
  btn.disabled = true;
  try {
    await api(`/api/projects/${S.projectId}/status`, { method: 'POST', body: { status } });
    $('#menuSheet').hidden = true;
    toast(status === 'done' ? 'Marked done' : 'Reopened');
    await refresh();
  } catch (err) { toast(err.message); }
  finally { btn.disabled = false; }
}
$('#toggleDone').addEventListener('click', toggleDone);
$('#doneBtn').addEventListener('click', toggleDone);
$('#deleteBtn').addEventListener('click', async (e) => {
  const b = e.currentTarget;
  if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Tap again to delete for good'; return; }
  await api(`/api/projects/${S.projectId}`, { method: 'DELETE' });
  $('#menuSheet').hidden = true;
  location.hash = '#/projects';
  toast('Project deleted');
});

let botEditing = null;
function openBot(id) {
  const b = S.data.bots.find((x) => x.id === id);
  if (!b) return;
  botEditing = b;
  const f = $('#botForm');
  $('#botSheetTitle').textContent = b.name;
  f.name.value = b.name;
  f.into.innerHTML = '<option value="">Choose a bot to merge into</option>'
    + S.data.bots.filter((x) => x.id !== id).map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
  openSheet('#botSheet');
}
$('#botForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try { await api(`/api/bots/${botEditing.id}`, { method: 'PATCH', body: { name: e.target.name.value } }); $('#botSheet').hidden = true; refresh(); }
  catch (err) { toast(err.message); }
});
$('#mergeBtn').addEventListener('click', async () => {
  const into = Number($('#botForm').into.value);
  if (!into) { toast('Pick the bot to merge into first'); return; }
  await api(`/api/bots/${botEditing.id}/merge`, { method: 'POST', body: { into } });
  $('#botSheet').hidden = true;
  toast('Merged');
  refresh();
});

window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(() => { if (!document.hidden && !document.querySelector('.sheet-wrap:not([hidden])')) refresh(); }, 15000);
api('/api/config').then((c) => {
  const owner = c.owner || '';
  ME = c.initials || 'Me';
  $('#ownerName').textContent = owner || 'there';
  $('#meInitials').textContent = ME;
  if (S.data && S.route !== 'detail') renderList();
  if (S.thread) renderThread();
}).catch(() => {});
route();
