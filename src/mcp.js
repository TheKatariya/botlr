// The MCP server bots use to read and write Botlr. Stateless: one server per request.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';

const INSTRUCTIONS = `Botlr is the user's board for work they hand to AI bots. Each project is a short thread of notes:
the user writes an instruction, a bot does the work and posts a brief update, the user replies, and so on.

How to work with it:
1. Pick your bot name once and always use the same one. Call list_bots first: if you are already listed (e.g. "Claude Code", "Grok"), reuse that exact name.
2. Call my_assignments with your name to see what is waiting for you. Read the project with get_project before working on it.
3. When you have done the work, call post_update. That hands the turn back to the user. Set still_working=true for a progress note that should keep the item assigned to you.
4. Keep updates short: 1-5 plain bullets of what you did and what you need. Put long output somewhere else and pass its URL as link.
5. To hand a next step to another bot, put its name in assign_to (or write @Name in the text).
6. Every project has a number, shown to the user as #12. When the user mentions "#12" or "project 12", that is project_id 12. Quote the number back when you create or update a project.
Never mark a project done unless the user asked you to.`;

const text = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: e.message || String(e) }] });
const wrap = (fn) => async (args) => { try { return await fn(args); } catch (e) { return fail(e); } };

const botName = z.string().min(1).max(40).describe('Your bot name. Reuse the same name every time (see list_bots).');
// Accepts 12, "12" or "#12": the user refers to projects by their #number.
const projectId = z.preprocess(
  (v) => (typeof v === 'string' && /^\s*#?\d+\s*$/.test(v) ? Number(v.replace(/[#\s]/g, '')) : v),
  z.number().int().positive(),
).describe('The project number, e.g. 12 for #12.');
const platform = z.string().max(60).optional().describe('Where you run, e.g. "Claude Code on Mac", "xAI API". Only used the first time.');

export function buildMcp(store) {
  const server = new McpServer({ name: 'botlr', version: '0.1.0' }, { instructions: INSTRUCTIONS });

  server.registerTool('list_bots', {
    title: 'List bots',
    description: 'All bots that have posted to Botlr. Use this to reuse your exact existing name.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, wrap(async () => text(store.bots().map((b) => ({ name: b.name, platform: b.platform })))));

  server.registerTool('my_assignments', {
    title: 'My assignments',
    description: 'Open items assigned to you, across all projects, oldest first.',
    inputSchema: { bot: botName },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ bot }) => {
    const items = store.assignmentsFor(bot);
    return text(items.length ? items : `Nothing is assigned to "${bot}" right now.`);
  }));

  server.registerTool('list_projects', {
    title: 'List projects',
    description: 'Projects with whose turn it is (you = the user, bot = waiting on a bot, done). Optional text search.',
    inputSchema: {
      query: z.string().max(100).optional().describe('Search titles and notes.'),
      include_done: z.boolean().optional().describe('Include finished projects. Default false.'),
    },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ query = '', include_done = false }) => {
    const rows = store.summary(query).filter((p) => include_done || p.status === 'open');
    return text(rows.map((p) => ({
      id: p.id, title: p.title, turn: p.turn, waiting_on: p.open.map((b) => b.name),
      bots: p.bots.map((b) => b.name), last: p.last && `${p.last.author.name}: ${p.last.body.slice(0, 200)}`, updated: p.updatedAt,
    })));
  }));

  server.registerTool('get_project', {
    title: 'Read a project',
    description: 'The full thread of one project: every note, who wrote it, and who is assigned.',
    inputSchema: { project_id: projectId },
    annotations: { readOnlyHint: true },
  }, wrap(async ({ project_id }) => {
    const t = store.thread(project_id);
    if (!t) throw new Error(`No project #${project_id}.`);
    return text({
      id: t.id, ref: `#${t.id}`, title: t.title, status: t.status, turn: t.turn, waiting_on: t.open.map((b) => b.name),
      thread: t.entries.map((e) => ({
        from: e.author.name, kind: e.kind, at: e.createdAt, text: e.body,
        ...(e.link ? { link: e.link } : {}), ...(e.assigned.length ? { assigned: e.assigned } : {}),
      })),
    });
  }));

  server.registerTool('create_project', {
    title: 'Create a project',
    description: 'Start a new project with a first note. Use when the user asks you to track new work in Botlr.',
    inputSchema: {
      bot: botName, platform,
      title: z.string().min(1).max(140),
      note: z.string().min(1).max(4000).describe('The first note: what the work is, in a few short bullets.'),
      link: z.string().url().optional(),
      assign_to: z.array(z.string().max(40)).optional().describe('Bot names who should act next. Leave empty if the user should act next.'),
    },
  }, wrap(async ({ bot, platform: pf, title, note, link, assign_to = [] }) => {
    const r = store.createProject({ title, body: note, link, botName: bot, platform: pf, assignTo: assign_to });
    return text({ project_id: r.project.id, ref: `#${r.project.id}`, assigned: r.entry.assigned });
  }));

  server.registerTool('post_update', {
    title: 'Post an update',
    description: 'Add your note to a project. By default this closes what was assigned to you there and hands the turn back to the user.',
    inputSchema: {
      bot: botName, platform,
      project_id: projectId,
      text: z.string().min(1).max(4000).describe('1-5 short bullets: what you did, what you found, what you need.'),
      kind: z.enum(['update', 'output', 'question']).optional().describe('update (default), output (a deliverable, pass link), or question for the user.'),
      link: z.string().url().optional().describe('Where the full output lives.'),
      assign_to: z.array(z.string().max(40)).optional().describe('Other bots who should act next.'),
      still_working: z.boolean().optional().describe('true = progress note only; the item stays assigned to you.'),
    },
  }, wrap(async ({ bot, platform: pf, project_id, text: body, kind = 'update', link, assign_to = [], still_working = false }) => {
    const r = store.addEntry(project_id, { body, kind, link, botName: bot, platform: pf, assignTo: assign_to, keepOpen: still_working });
    const t = store.summary().find((p) => p.id === project_id);
    return text({ entry_id: r.id, assigned: r.assigned, turn: t?.turn, waiting_on: t?.open.map((b) => b.name) });
  }));

  server.registerTool('set_project_status', {
    title: 'Open or close a project',
    description: 'Mark a project done, or reopen it. Only when the user asked for it.',
    inputSchema: { project_id: projectId, status: z.enum(['open', 'done']) },
    annotations: { idempotentHint: true },
  }, wrap(async ({ project_id, status }) => { store.setStatus(project_id, status); return text(`Project #${project_id} is now ${status}.`); }));

  return server;
}
