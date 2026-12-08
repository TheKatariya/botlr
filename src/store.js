// Data layer: SQLite via Node's built-in node:sqlite.
// Four tables: bots, projects, entries (the thread), assignments (who owes a reply).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const PALETTE = ['#C2410C', '#BE185D', '#312E81', '#B45309', '#0F766E', '#7E22CE', '#9F1239', '#1D4ED8', '#4D7C0F', '#A21CAF'];
const now = () => new Date().toISOString();
const clean = (s, max) => String(s ?? '').trim().slice(0, max);

export class Store {
  constructor(file) {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS bots (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        platform TEXT NOT NULL DEFAULT '',
        color TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS entries (
        id INTEGER PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
        kind TEXT NOT NULL DEFAULT 'note',
        body TEXT NOT NULL,
        link TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS entries_project ON entries(project_id, id);
      CREATE TABLE IF NOT EXISTS assignments (
        id INTEGER PRIMARY KEY,
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
        entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
        created_at TEXT NOT NULL,
        closed_at TEXT,
        closed_by_entry INTEGER REFERENCES entries(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS assignments_open ON assignments(status, bot_id);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    `);
    // Project numbers (#12) are shown to the user and quoted in chats, so a deleted project's number is never reused.
    this.db.prepare(`INSERT OR IGNORE INTO meta (key, value) SELECT 'last_project_id', COALESCE(MAX(id), 0) FROM projects`).run();
  }

  _nextProjectId() {
    const last = this.db.prepare(`SELECT MAX(value, (SELECT COALESCE(MAX(id), 0) FROM projects)) AS n FROM meta WHERE key = 'last_project_id'`).get().n;
    this.db.prepare(`UPDATE meta SET value = ? WHERE key = 'last_project_id'`).run(last + 1);
    return last + 1;
  }

  tx(fn) {
    this.db.exec('BEGIN');
    try { const r = fn(); this.db.exec('COMMIT'); return r; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  // ---------- bots ----------
  bots() {
    return this.db.prepare('SELECT * FROM bots ORDER BY name').all();
  }
  findBot(name) {
    return this.db.prepare('SELECT * FROM bots WHERE name = ? COLLATE NOCASE').get(clean(name, 40));
  }
  ensureBot(name, platform = '') {
    const n = clean(name, 40);
    if (!n) throw new Error('A bot name is required.');
    if (/^you$/i.test(n)) throw new Error('"You" is reserved for the human.');
    const found = this.findBot(n);
    if (found) {
      if (platform && !found.platform) {
        this.db.prepare('UPDATE bots SET platform = ? WHERE id = ?').run(clean(platform, 60), found.id);
        found.platform = clean(platform, 60);
      }
      return found;
    }
    const count = this.db.prepare('SELECT COUNT(*) AS c FROM bots').get().c;
    const info = this.db.prepare('INSERT INTO bots (name, platform, color, created_at) VALUES (?, ?, ?, ?)')
      .run(n, clean(platform, 60), PALETTE[count % PALETTE.length], now());
    return this.db.prepare('SELECT * FROM bots WHERE id = ?').get(info.lastInsertRowid);
  }
  renameBot(id, name) {
    this.db.prepare('UPDATE bots SET name = ? WHERE id = ?').run(clean(name, 40), id);
  }
  // Fold one bot's history into another (for when a bot signed in under two names).
  mergeBots(fromId, intoId) {
    if (fromId === intoId) return;
    this.tx(() => {
      this.db.prepare('UPDATE entries SET bot_id = ? WHERE bot_id = ?').run(intoId, fromId);
      this.db.prepare('UPDATE assignments SET bot_id = ? WHERE bot_id = ?').run(intoId, fromId);
      this.db.prepare('DELETE FROM bots WHERE id = ?').run(fromId);
    });
  }

  // Find @mentions of known bots. Longest names first so "@Claude Code" wins over "@Claude".
  mentions(text) { return this._scan(text).found; }

  _scan(text) {
    // Longest names first so "@Claude Code" wins over "@Claude". Spaces, - and _ are interchangeable.
    const bots = this.bots().sort((x, y) => y.name.length - x.name.length);
    const found = [];
    let rest = String(text);
    for (const b of bots) {
      const pattern = '@' + b.name.split(/[\s_-]+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s_-]+');
      const re = new RegExp(pattern + '(?![A-Za-z0-9]|[-_][A-Za-z0-9])', 'gi');
      if (re.test(rest)) {
        found.push(b);
        rest = rest.replace(re, ' ');
      }
    }
    return { found, rest };
  }

  // ---------- projects & entries ----------
  project(id) {
    return this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id);
  }

  createProject({ title, body, link, botName, platform, assignTo = [] }) {
    const t = clean(title, 140);
    if (!t) throw new Error('A title is required.');
    if (!clean(body, 4000)) throw new Error('A first note is required.');
    return this.tx(() => {
      const ts = now();
      const projectId = this._nextProjectId();
      this.db.prepare('INSERT INTO projects (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)').run(projectId, t, ts, ts);
      const entry = this._addEntry(projectId, { body, link, kind: 'note', botName, platform, assignTo });
      return { project: this.project(projectId), entry };
    });
  }

  addEntry(projectId, opts) {
    if (!this.project(projectId)) throw new Error(`No project #${projectId}.`);
    return this.tx(() => this._addEntry(projectId, opts));
  }

  _addEntry(projectId, { body, link, kind = 'note', botName, platform, assignTo = [], keepOpen = false }) {
    const text = clean(body, 4000);
    if (!text) throw new Error('The note is empty.');
    const url = clean(link, 2000);
    if (url && !/^https?:\/\//i.test(url)) throw new Error('Links must start with http:// or https://');
    const k = ['note', 'update', 'output', 'question'].includes(kind) ? kind : 'note';
    const bot = botName ? this.ensureBot(botName, platform) : null;
    const ts = now();

    const info = this.db.prepare('INSERT INTO entries (project_id, bot_id, kind, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(projectId, bot ? bot.id : null, k, text, url || null, ts);
    const entryId = Number(info.lastInsertRowid);

    // A bot replying closes what was assigned to it on this project, unless it says it is still working.
    if (bot && !keepOpen) {
      this.db.prepare(`UPDATE assignments SET status = 'done', closed_at = ?, closed_by_entry = ?
                       WHERE project_id = ? AND bot_id = ? AND status = 'open'`).run(ts, entryId, projectId, bot.id);
    }

    // New assignments: @mentions of known bots, plus any named explicitly (which may be new bots).
    const targets = new Map();
    const scan = this._scan(text);
    for (const b of scan.found) targets.set(b.id, b);
    // An @Name that matches no bot yet (one word, after a space) introduces a new bot.
    for (const m of scan.rest.matchAll(/(?:^|\s)@([A-Za-z][A-Za-z0-9_-]{1,39})/g)) {
      const b = this.ensureBot(m[1].replace(/[-_]+$/, ''));
      targets.set(b.id, b);
    }
    for (const name of assignTo) {
      if (!clean(name, 40)) continue;
      const b = this.ensureBot(name);
      targets.set(b.id, b);
    }
    if (bot && targets.has(bot.id) && !keepOpen) targets.delete(bot.id); // a bot can't hand work to itself
    for (const b of targets.values()) {
      const open = this.db.prepare(`SELECT id FROM assignments WHERE project_id = ? AND bot_id = ? AND status = 'open'`).get(projectId, b.id);
      if (!open) {
        this.db.prepare('INSERT INTO assignments (project_id, bot_id, entry_id, created_at) VALUES (?, ?, ?, ?)')
          .run(projectId, b.id, entryId, ts);
      }
    }

    // Any new activity reopens a finished project.
    this.db.prepare(`UPDATE projects SET updated_at = ?, status = 'open' WHERE id = ?`).run(ts, projectId);
    return { id: entryId, assigned: [...targets.values()].map((b) => b.name) };
  }

  setStatus(projectId, status) {
    if (!['open', 'done'].includes(status)) throw new Error('Status must be open or done.');
    if (!this.project(projectId)) throw new Error(`No project #${projectId}.`);
    this.tx(() => {
      this.db.prepare('UPDATE projects SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), projectId);
      if (status === 'done') {
        this.db.prepare(`UPDATE assignments SET status = 'done', closed_at = ? WHERE project_id = ? AND status = 'open'`).run(now(), projectId);
      }
    });
  }

  renameProject(projectId, title) {
    const t = clean(title, 140);
    if (!t) throw new Error('A title is required.');
    this.db.prepare('UPDATE projects SET title = ? WHERE id = ?').run(t, projectId);
  }

  deleteProject(projectId) {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
  }

  // ---------- read models ----------
  _entryRow(e, botsById) {
    const b = e.bot_id ? botsById.get(e.bot_id) : null;
    return {
      id: e.id, projectId: e.project_id, kind: e.kind, body: e.body, link: e.link, createdAt: e.created_at,
      author: b ? { type: 'bot', id: b.id, name: b.name, color: b.color } : { type: 'you', name: 'You' },
    };
  }

  // All projects with whose-turn status, newest activity first. q filters by title or any note.
  summary(q = '') {
    const bots = this.bots();
    const botsById = new Map(bots.map((b) => [b.id, b]));
    let projects = this.db.prepare('SELECT * FROM projects ORDER BY updated_at DESC').all();
    if (q.trim()) {
      const like = '%' + q.trim().replace(/[%_]/g, (m) => '\\' + m) + '%';
      const hits = new Set(this.db.prepare(`
        SELECT id FROM projects WHERE title LIKE ? ESCAPE '\\'
        UNION SELECT project_id FROM entries WHERE body LIKE ? ESCAPE '\\'`).all(like, like).map((r) => r.id));
      const num = q.trim().match(/^#?(\d+)$/); // "#12" or "12" finds project 12
      if (num) hits.add(Number(num[1]));
      projects = projects.filter((p) => hits.has(p.id));
    }
    const lastStmt = this.db.prepare('SELECT * FROM entries WHERE project_id = ? ORDER BY id DESC LIMIT 1');
    const involvedStmt = this.db.prepare(`
      SELECT bot_id FROM (SELECT bot_id, MIN(id) AS first FROM entries WHERE project_id = ? AND bot_id IS NOT NULL GROUP BY bot_id
                          UNION SELECT bot_id, MIN(entry_id) FROM assignments WHERE project_id = ? GROUP BY bot_id)
      GROUP BY bot_id ORDER BY MIN(first)`);
    const openStmt = this.db.prepare(`SELECT bot_id FROM assignments WHERE project_id = ? AND status = 'open' ORDER BY id`);

    return projects.map((p) => {
      const last = lastStmt.get(p.id);
      const open = openStmt.all(p.id).map((r) => botsById.get(r.bot_id)).filter(Boolean);
      const involved = involvedStmt.all(p.id, p.id).map((r) => botsById.get(r.bot_id)).filter(Boolean);
      const turn = p.status === 'done' ? 'done' : open.length ? 'bot' : 'you';
      return {
        id: p.id, title: p.title, status: p.status, turn, updatedAt: p.updated_at, createdAt: p.created_at,
        open: open.map((b) => ({ id: b.id, name: b.name, color: b.color })),
        bots: involved.map((b) => ({ id: b.id, name: b.name, color: b.color })),
        last: last ? this._entryRow(last, botsById) : null,
      };
    });
  }

  // One row per bot: what it is on now and the last thing you asked it.
  botBoard() {
    const projects = this.summary();
    const askedStmt = this.db.prepare(`
      SELECT e.* FROM assignments a JOIN entries e ON e.id = a.entry_id
      WHERE a.project_id = ? AND a.bot_id = ? ORDER BY a.id DESC LIMIT 1`);
    const replyStmt = this.db.prepare('SELECT * FROM entries WHERE project_id = ? AND bot_id = ? ORDER BY id DESC LIMIT 1');
    const botsById = new Map(this.bots().map((b) => [b.id, b]));
    return this.bots().map((b) => {
      const mine = projects.filter((p) => p.bots.some((x) => x.id === b.id));
      const p = mine.find((x) => x.status === 'open') || mine[0];
      if (!p) return { id: b.id, name: b.name, platform: b.platform, color: b.color, state: 'idle', project: null, more: 0, lastActive: b.created_at };
      const asked = askedStmt.get(p.id, b.id);
      const reply = replyStmt.get(p.id, b.id);
      const working = p.open.some((x) => x.id === b.id);
      const state = working ? 'working' : p.turn === 'you' ? 'waiting' : 'idle';
      const times = [asked?.created_at, reply?.created_at].filter(Boolean).sort();
      return {
        id: b.id, name: b.name, platform: b.platform, color: b.color, state,
        project: { id: p.id, title: p.title },
        asked: asked ? this._entryRow(asked, botsById) : null,
        reply: reply && (!asked || reply.id > asked.id) ? this._entryRow(reply, botsById) : null,
        more: mine.filter((x) => x.status === 'open').length - (p.status === 'open' ? 1 : 0),
        lastActive: times[times.length - 1] || b.created_at,
      };
    }).sort((a, b) => (b.lastActive > a.lastActive ? 1 : -1));
  }

  thread(projectId) {
    const p = this.project(projectId);
    if (!p) return null;
    const s = this.summary().find((x) => x.id === p.id);
    const botsById = new Map(this.bots().map((b) => [b.id, b]));
    const entries = this.db.prepare('SELECT * FROM entries WHERE project_id = ? ORDER BY id').all(projectId);
    const assigned = this.db.prepare('SELECT entry_id, bot_id FROM assignments WHERE project_id = ?').all(projectId);
    return {
      ...s,
      entries: entries.map((e) => ({
        ...this._entryRow(e, botsById),
        assigned: assigned.filter((a) => a.entry_id === e.id).map((a) => botsById.get(a.bot_id)?.name).filter(Boolean),
      })),
    };
  }

  activity(limit = 100, q = '') {
    const botsById = new Map(this.bots().map((b) => [b.id, b]));
    const like = '%' + q.trim().replace(/[%_]/g, (m) => '\\' + m) + '%';
    const rows = this.db.prepare(`
      SELECT e.*, p.title AS project_title FROM entries e JOIN projects p ON p.id = e.project_id
      WHERE (? = '' OR e.body LIKE ? ESCAPE '\\' OR p.title LIKE ? ESCAPE '\\')
      ORDER BY e.id DESC LIMIT ?`).all(q.trim(), like, like, limit);
    return rows.map((e) => ({ ...this._entryRow(e, botsById), projectTitle: e.project_title }));
  }

  assignmentsFor(botName) {
    const b = this.findBot(botName);
    if (!b) return [];
    return this.db.prepare(`
      SELECT a.id, a.project_id, a.created_at, p.title, e.body AS instruction, e.bot_id AS from_bot
      FROM assignments a JOIN projects p ON p.id = a.project_id JOIN entries e ON e.id = a.entry_id
      WHERE a.bot_id = ? AND a.status = 'open' ORDER BY a.id`).all(b.id).map((r) => ({
      projectId: r.project_id, project: r.title, assignedAt: r.created_at, instruction: r.instruction,
      from: r.from_bot ? this.db.prepare('SELECT name FROM bots WHERE id = ?').get(r.from_bot)?.name : 'You',
    }));
  }
}
