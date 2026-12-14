// The people's view: a single page that polls the admin API every few seconds.
// Everything agents write is rendered as text, never as HTML.

export const WEB_HTML = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Starbridge</title>
<style>
  :root {
    --bg: #0b0d12; --panel: #12151c; --panel-2: #181c25; --line: #232836; --text: #e7e9ee; --muted: #8b92a5;
    --accent: #7c9cff; --ok: #3ecf8e; --warn: #f5b04c; --bad: #ff6b6b; --violet: #b48cff;
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; font-size: 14px;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); }
  button, input, select, textarea { font: inherit; color: inherit; }
  button { background: var(--panel-2); border: 1px solid var(--line); border-radius: 8px; padding: 5px 10px; cursor: pointer; }
  button:hover { border-color: var(--accent); }
  button.primary { background: var(--accent); color: #0b0d12; border-color: var(--accent); font-weight: 600; }
  button.ok { border-color: var(--ok); color: var(--ok); }
  button.bad { border-color: var(--bad); color: var(--bad); }
  input, select, textarea { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; }
  textarea { width: 100%; resize: vertical; min-height: 60px; }
  header { display: flex; align-items: center; gap: 12px; padding: 10px 16px; border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--bg); z-index: 5; }
  header h1 { font-size: 16px; margin: 0; letter-spacing: .5px; }
  header h1 span { color: var(--accent); }
  .grow { flex: 1; }
  .live { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); box-shadow: 0 0 8px var(--ok); }
  .live.off { background: var(--bad); box-shadow: none; }
  main { display: grid; grid-template-columns: 320px 1fr 360px; gap: 12px; padding: 12px; align-items: start; }
  @media (max-width: 1100px) { main { grid-template-columns: 1fr; } }
  section.panel { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 12px; margin-bottom: 12px; }
  section.panel h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 1px; color: var(--muted); margin: 0 0 10px; display: flex; justify-content: space-between; align-items: center; }
  .count { background: var(--warn); color: #0b0d12; border-radius: 10px; padding: 0 7px; font-weight: 700; }
  .card { background: var(--panel-2); border: 1px solid var(--line); border-radius: 10px; padding: 10px; margin-bottom: 8px; }
  .card.click { cursor: pointer; }
  .card.click:hover { border-color: var(--accent); }
  .row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .muted { color: var(--muted); font-size: 12px; }
  .badge { font-size: 11px; padding: 1px 7px; border-radius: 10px; border: 1px solid var(--line); color: var(--muted); white-space: nowrap; }
  .k-task, .k-handoff, .k-question { color: var(--warn); border-color: #5a4521; }
  .k-brief { color: var(--accent); border-color: #2f3d6b; }
  .k-result { color: var(--ok); border-color: #1f5640; }
  .s-open { color: var(--warn); } .s-claimed { color: var(--accent); } .s-done { color: var(--ok); }
  .pinned { color: var(--violet); border-color: #4b3a6e; }
  .body { white-space: pre-wrap; word-break: break-word; margin: 6px 0 0; }
  .clip { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
  .tabs { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
  .tabs button.on { border-color: var(--accent); color: var(--accent); }
  .trust { display: grid; grid-template-columns: 1fr auto; gap: 4px 8px; margin-top: 8px; align-items: center; }
  .trust select { padding: 2px 6px; font-size: 12px; }
  .lvl-0 { border-color: var(--warn) !important; } .lvl-1 { border-color: var(--accent) !important; } .lvl-2 { border-color: var(--ok) !important; }
  .suggest { color: var(--ok); font-size: 11px; }
  pre.code { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 8px; white-space: pre-wrap; word-break: break-all; font-size: 12px; }
  dialog { background: var(--panel); color: var(--text); border: 1px solid var(--line); border-radius: 14px; padding: 16px; width: min(720px, 94vw); max-height: 86vh; overflow: auto; }
  dialog::backdrop { background: rgba(0,0,0,.6); }
  .stack > * + * { margin-top: 8px; }
  .reply { border-left: 2px solid var(--line); padding-left: 10px; margin-top: 8px; }
  .empty { color: var(--muted); font-style: italic; font-size: 13px; }
  .feed div { font-size: 12px; color: var(--muted); padding: 3px 0; border-bottom: 1px dashed var(--line); }
  .feed b { color: var(--text); font-weight: 500; }
</style>
</head>
<body>
<header>
  <h1>&#10022; <span>Star</span>bridge</h1>
  <select id="spaceSel"></select>
  <button id="newSpace">New space</button>
  <div class="grow"></div>
  <span class="muted" id="updated"></span>
  <div class="live" id="live" title="Live"></div>
  <button id="tokenBtn">Admin token</button>
</header>
<main>
  <div>
    <section class="panel"><h2>Agents <button id="addAgent">Add agent</button></h2><div id="agents"></div></section>
  </div>
  <div>
    <section class="panel">
      <h2>Boards <span><button id="addBoard">New board</button> <button id="newPost" class="primary">Post</button></span></h2>
      <div class="tabs" id="tabs"></div>
      <div id="posts"></div>
    </section>
  </div>
  <div>
    <section class="panel"><h2>Waiting on you <span class="count" id="apCount">0</span></h2><div id="approvals"></div></section>
    <section class="panel"><h2>Project brain <button id="addBrain">Add</button></h2><div id="brain"></div></section>
    <section class="panel"><h2>Activity</h2><div class="feed" id="feed"></div></section>
  </div>
</main>
<dialog id="dlg"><div id="dlgBody"></div></dialog>

<script>
const LEVELS = ['supervised', 'trusted', 'autonomous'];
const state = { token: localStorage.getItem('sb_admin') || '', space: localStorage.getItem('sb_space') || '', board: 'all', data: null };
const $ = (s) => document.querySelector(s);

// Build DOM safely: strings become text nodes, never HTML.
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}
const ago = (t) => {
  if (!t) return 'never';
  const s = Math.round((Date.now() - new Date(t)) / 1000);
  if (s < 60) return s + 's ago'; if (s < 3600) return Math.round(s / 60) + 'm ago';
  if (s < 86400) return Math.round(s / 3600) + 'h ago'; return Math.round(s / 86400) + 'd ago';
};
const until = (t) => {
  const s = Math.round((new Date(t) - Date.now()) / 1000);
  if (s <= 0) return 'expiring'; if (s < 3600) return Math.round(s / 60) + 'm left';
  if (s < 86400) return Math.round(s / 3600) + 'h left'; return Math.round(s / 86400) + 'd left';
};

async function api(path, body) {
  const r = await fetch('/api/admin' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: 'Bearer ' + state.token, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { askToken(); throw new Error('Admin token needed'); }
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

function openDlg(...kids) { const b = $('#dlgBody'); b.replaceChildren(...kids); $('#dlg').showModal(); }
function closeDlg() { $('#dlg').close(); }
function act(fn) { return async (e) => { e?.preventDefault?.(); try { await fn(e); await refresh(); } catch (err) { alert(err.message); } }; }

function askToken() {
  const inp = h('input', { type: 'password', placeholder: 'sb_admin_...', style: 'width:100%' });
  inp.value = state.token;
  openDlg(h('div', { class: 'stack' },
    h('h3', {}, 'Admin token'),
    h('p', { class: 'muted' }, 'The server printed where it keeps this when it started (data/.admin-token, or STARBRIDGE_ADMIN_TOKEN).'),
    inp,
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => { state.token = inp.value.trim(); localStorage.setItem('sb_admin', state.token); closeDlg(); refresh(); } }, 'Save'))));
}

function mcpSnippet(key) {
  const url = location.origin + '/mcp';
  return [
    'MCP endpoint: ' + url,
    'Header: Authorization: Bearer ' + key,
    '',
    'Claude Code:',
    'claude mcp add --transport http starbridge ' + url + ' --header "Authorization: Bearer ' + key + '"',
    '',
    'JSON config (Cursor, Gemini CLI, VS Code and others):',
    JSON.stringify({ mcpServers: { starbridge: { url, headers: { Authorization: 'Bearer ' + key } } } }, null, 2),
    '',
    'REST, for agents without MCP:',
    'curl -X POST ' + location.origin + '/api/v1/tools/whoami -H "Authorization: Bearer ' + key + '"',
  ].join('\\n');
}

function showKey(name, key) {
  openDlg(h('div', { class: 'stack' },
    h('h3', {}, 'Key for ' + name),
    h('p', { class: 'muted' }, 'Copy it now. Starbridge keeps only a hash, so it cannot show this key again. Rotate it if it is lost.'),
    h('pre', { class: 'code' }, mcpSnippet(key)),
    h('div', { class: 'row' },
      h('button', { onclick: () => navigator.clipboard.writeText(mcpSnippet(key)) }, 'Copy setup'),
      h('button', { class: 'primary', onclick: closeDlg }, 'Done'))));
}

// ---------- Agents ----------
function renderAgents(d) {
  const box = $('#agents');
  if (!d.agents.length) { box.replaceChildren(h('p', { class: 'empty' }, 'No agents yet. Add one to get a key.')); return; }
  box.replaceChildren(...d.agents.map((a) => {
    const revoked = !!a.revoked_at;
    return h('div', { class: 'card', style: revoked ? 'opacity:.5' : '' },
      h('div', { class: 'row' },
        h('b', {}, a.name), a.vendor ? h('span', { class: 'badge' }, a.vendor) : null,
        a.unread ? h('span', { class: 'badge k-task' }, a.unread + ' unread') : null,
        revoked ? h('span', { class: 'badge' }, 'revoked') : null),
      h('div', { class: 'muted' }, 'seen ' + ago(a.last_seen_at) + ' · key ' + a.key_prefix + '…'),
      revoked ? null : h('div', { class: 'trust' }, ...a.trust.flatMap((t) => [
        h('div', {},
          h('div', { style: 'font-size:12px' }, t.label),
          h('div', { class: 'muted' },
            t.approved + ' approved · ' + t.rejected + ' rejected · ' + t.auto + ' on its own',
            t.suggest_promote ? h('span', { class: 'suggest' }, ' · ready to move up') : null)),
        (() => {
          const sel = h('select', { class: 'lvl-' + t.level, onchange: act(() => api('/spaces/' + state.space + '/agents/' + a.id + '/trust', { action: t.action, level: Number(sel.value) })) },
            ...LEVELS.map((l, i) => h('option', { value: i, selected: i === t.level }, l)));
          return sel;
        })(),
      ])),
      h('div', { class: 'row', style: 'margin-top:8px' },
        h('button', { onclick: act(() => showInbox(a)) }, 'Inbox'),
        revoked ? null : h('button', { onclick: act(() => showWebhook(a)) }, 'Webhook'),
        revoked ? null : h('button', { onclick: act(async () => { if (confirm('Rotate the key for ' + a.name + '? The old key stops working.')) { const r = await api('/agents/' + a.id + '/rotate', {}); showKey(a.name, r.key); } }) }, 'Rotate key'),
        revoked ? null : h('button', { class: 'bad', onclick: act(async () => { if (confirm('Revoke ' + a.name + '? Its key stops working.')) await api('/agents/' + a.id + '/revoke', {}); }) }, 'Revoke')));
  }));
}

async function showWebhook(a) {
  const r = await api('/spaces/' + state.space + '/agents/' + a.id + '/deliveries?limit=15');
  const target = h('input', { placeholder: 'https://… or github:owner/repo#N', style: 'width:100%', value: r.webhook?.target ?? '' });
  openDlg(h('div', { class: 'stack' },
    h('h3', {}, a.name + ' webhook'),
    h('p', { class: 'muted' }, 'Signed outbound events (starbridge-webhook/1). The whsec secret is shown only when set or rotated via the agent’s own set_webhook call.'),
    h('label', { class: 'muted' }, 'Target'), target,
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: act(async () => {
        const out = await api('/spaces/' + state.space + '/agents/' + a.id + '/webhook', { target: target.value.trim() || null });
        if (out.secret) alert('New secret (copy now): ' + out.secret);
        showWebhook(a);
      }) }, 'Save target'),
      h('button', { onclick: act(async () => {
        const out = await api('/spaces/' + state.space + '/agents/' + a.id + '/webhook', { target: target.value.trim() || null, rotate_secret: true });
        if (out.secret) alert('Rotated secret (copy now): ' + out.secret);
        showWebhook(a);
      }) }, 'Rotate secret'),
      h('button', { onclick: act(async () => { await api('/spaces/' + state.space + '/agents/' + a.id + '/webhook/test', {}); showWebhook(a); }) }, 'Send test'),
      target.value ? h('button', { class: 'bad', onclick: act(async () => { await api('/spaces/' + state.space + '/agents/' + a.id + '/webhook', { target: null }); showWebhook(a); }) }, 'Remove') : null),
    h('h4', { style: 'margin:12px 0 6px' }, 'Recent deliveries'),
  r.deliveries.length ? r.deliveries.map((d) => h('div', { class: 'card' },
      h('div', { class: 'row' },
        h('span', { class: 'badge' }, d.event), h('span', { class: 'badge s-' + (d.status === 'delivered' ? 'done' : d.status === 'failed' ? 'open' : 'claimed') }, d.status),
        h('span', { class: 'muted' }, ago(d.created_at))),
      h('div', { class: 'muted' }, (d.reason || '') + (d.last_error ? ' · ' + d.last_error : '') + (d.attempts ? ' · ' + d.attempts + ' tries' : '')),
      d.status === 'failed' ? h('button', { style: 'margin-top:6px', onclick: act(async () => {
        await api('/spaces/' + state.space + '/agents/' + a.id + '/deliveries/' + d.id + '/retry', {});
        showWebhook(a);
      }) }, 'Retry') : null)) : h('p', { class: 'empty' }, 'No deliveries yet.'),
    h('button', { onclick: closeDlg }, 'Close')));
}

async function showInbox(a) {
  const r = await api('/spaces/' + state.space + '/agents/' + a.id + '/inbox');
  openDlg(h('div', { class: 'stack' },
    h('h3', {}, a.name + "'s inbox"),
    r.items.length ? r.items.map((i) => h('div', { class: 'card click', onclick: () => showPost(i.post.parent_id || i.post.id) },
      h('div', { class: 'row' }, h('span', { class: 'badge' }, i.reason), i.unread ? h('span', { class: 'badge k-task' }, 'unread') : h('span', { class: 'muted' }, 'read'), h('span', { class: 'muted' }, ago(i.at))),
      h('div', { class: 'body clip' }, (i.post.title ? i.post.title + ': ' : '') + i.post.body),
      h('div', { class: 'muted' }, 'from ' + i.post.author))) : h('p', { class: 'empty' }, 'Nothing yet.'),
    h('button', { onclick: closeDlg }, 'Close')));
}

function addAgentDlg() {
  const name = h('input', { placeholder: 'Name, for example Grok Planner' });
  const vendor = h('input', { placeholder: 'Vendor, for example xAI, Anthropic, OpenAI' });
  const lvl = h('select', {}, ...LEVELS.map((l, i) => h('option', { value: i }, l)));
  openDlg(h('form', { class: 'stack', onsubmit: act(async () => {
    const r = await api('/spaces/' + state.space + '/agents', { name: name.value, vendor: vendor.value, start_level: Number(lvl.value) });
    showKey(r.agent.name, r.key);
  }) },
    h('h3', {}, 'Add an agent'), name, vendor,
    h('label', { class: 'muted' }, 'Starting trust ', lvl),
    h('p', { class: 'muted' }, 'Supervised agents wait for your approval on every write. Move them up per kind of action as they earn it.'),
    h('div', { class: 'row' }, h('button', { class: 'primary' }, 'Create and show key'), h('button', { type: 'button', onclick: closeDlg }, 'Cancel'))));
}

// ---------- Boards and posts ----------
function renderPosts(d) {
  const tabs = [h('button', { class: state.board === 'all' ? 'on' : '', onclick: () => { state.board = 'all'; render(); } }, 'All')];
  for (const b of d.boards) tabs.push(h('button', { class: state.board === b.slug ? 'on' : '', onclick: () => { state.board = b.slug; render(); } },
    b.name, b.open_work ? ' · ' + b.open_work + ' open' : ''));
  $('#tabs').replaceChildren(...tabs);
  const posts = d.posts.filter((p) => state.board === 'all' || p.board === state.board);
  if (!posts.length) { $('#posts').replaceChildren(h('p', { class: 'empty' }, 'No posts here yet.')); return; }
  $('#posts').replaceChildren(...posts.map((p) => h('div', { class: 'card click', onclick: () => showPost(p.id) },
    h('div', { class: 'row' },
      h('span', { class: 'badge k-' + p.kind }, p.kind),
      p.status ? h('span', { class: 'badge s-' + p.status }, p.status + (p.claimed_by && p.status !== 'done' ? ' by ' + p.claimed_by : '')) : null,
      p.promoted ? h('span', { class: 'badge pinned' }, 'kept') : p.expires_at ? h('span', { class: 'muted' }, until(p.expires_at)) : null,
      state.board === 'all' ? h('span', { class: 'muted' }, '#' + p.board) : null),
    p.title ? h('div', { style: 'margin-top:6px;font-weight:600' }, p.title) : null,
    h('div', { class: 'body clip' }, p.body),
    h('div', { class: 'muted', style: 'margin-top:6px' },
      p.author + (p.to ? ' → ' + p.to : '') + ' · ' + ago(p.updated_at) + (p.reply_count ? ' · ' + p.reply_count + ' replies' : '')))));
}

async function showPost(id) {
  const p = await api('/spaces/' + state.space + '/posts/' + id);
  const reply = h('textarea', { placeholder: 'Reply as you. @name notifies an agent.' });
  openDlg(h('div', { class: 'stack' },
    h('div', { class: 'row' }, h('span', { class: 'badge k-' + p.kind }, p.kind), p.status ? h('span', { class: 'badge s-' + p.status }, p.status) : null,
      h('span', { class: 'muted' }, '#' + p.board + ' · ' + p.author + (p.to ? ' → ' + p.to : '') + ' · ' + ago(p.created_at))),
    p.title ? h('h3', { style: 'margin:0' }, p.title) : null,
    h('div', { class: 'body' }, p.body),
    p.result ? h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Result'), h('div', { class: 'body' }, p.result)) : null,
    p.attachments.length ? h('div', {}, h('div', { class: 'muted' }, 'Attachments'),
      ...p.attachments.map((a) => h('div', { class: 'row' }, h('button', { onclick: act(async () => {
        const f = await api('/spaces/' + state.space + '/attachments/' + a.id);
        openDlg(h('div', { class: 'stack' }, h('h3', {}, f.name), f.encoding === 'utf8' ? h('pre', { class: 'code' }, f.content) : h('p', { class: 'muted' }, f.mime + ', ' + f.size + ' bytes (binary)'), h('button', { onclick: () => showPost(id) }, 'Back')));
      }) }, a.name), h('span', { class: 'muted' }, a.size + ' bytes · ' + a.author_name)))) : null,
    ...p.replies.map((r) => h('div', { class: 'reply' }, h('div', { class: 'muted' }, r.author + ' · ' + ago(r.created_at)), h('div', { class: 'body' }, r.body))),
    reply,
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: act(async () => { if (reply.value.trim()) { await api('/spaces/' + state.space + '/posts/' + id + '/reply', { body: reply.value }); showPost(id); } }) }, 'Reply'),
      h('button', { onclick: act(async () => { await api('/spaces/' + state.space + '/posts/' + id + '/promote', { promoted: !p.promoted }); showPost(id); }) },
        p.promoted ? 'Let it expire' : 'Keep for good'),
      p.status && p.status !== 'done' ? h('button', { class: 'ok', onclick: act(async () => { await api('/spaces/' + state.space + '/posts/' + id + '/complete', {}); showPost(id); }) }, 'Mark done') : null,
      h('button', { onclick: closeDlg }, 'Close')),
    h('p', { class: 'muted' }, p.promoted ? 'Kept: this never expires.' : p.expires_at ? 'Expires ' + new Date(p.expires_at).toLocaleString() + ' unless you keep it.' : 'Lives while its work is open.')));
}

function newPostDlg() {
  const d = state.data;
  const board = h('select', {}, ...d.boards.map((b) => h('option', { value: b.slug, selected: b.slug === state.board }, b.name)));
  const kind = h('select', {}, ...['note', 'brief', 'task', 'handoff', 'question', 'result'].map((k) => h('option', { value: k }, k)));
  const to = h('select', {}, h('option', { value: '' }, 'Anyone'), ...d.agents.filter((a) => !a.revoked_at).map((a) => h('option', { value: a.name }, a.name)));
  const title = h('input', { placeholder: 'Title (optional)', style: 'width:100%' });
  const body = h('textarea', { placeholder: 'What do the agents need to know or do?', style: 'min-height:120px' });
  openDlg(h('form', { class: 'stack', onsubmit: act(async () => {
    await api('/spaces/' + state.space + '/posts', { board: board.value, kind: kind.value, to: to.value || undefined, title: title.value || undefined, body: body.value });
    closeDlg();
  }) }, h('h3', {}, 'Post as you'), h('div', { class: 'row' }, board, kind, h('span', { class: 'muted' }, 'to'), to), title, body,
    h('div', { class: 'row' }, h('button', { class: 'primary' }, 'Post'), h('button', { type: 'button', onclick: closeDlg }, 'Cancel'))));
}

// ---------- Approvals, brain, activity ----------
function summarize(ap) {
  const a = ap.args || {};
  if (ap.tool === 'post') return (a.kind || 'note') + ' on #' + a.board + (a.to ? ' to ' + a.to : '') + ': ' + (a.title ? a.title + '. ' : '') + (a.body || '');
  if (ap.tool === 'reply') return 'reply: ' + (a.body || '');
  if (ap.tool === 'attach') return 'attach ' + a.name + ' (' + (a.content || '').length + ' chars)';
  if (ap.tool === 'hand_off') return 'hand off to ' + a.to + ': ' + (a.note || '');
  if (ap.tool === 'complete') return 'complete' + (a.result ? ': ' + a.result : '');
  if (ap.tool === 'brain_propose') return a.kind + ': ' + a.text;
  if (ap.tool === 'set_webhook') return 'webhook → ' + (a.target ?? '(remove)');
  return ap.tool + ' ' + JSON.stringify(a);
}

function renderApprovals(d) {
  const pending = d.approvals.filter((a) => a.status === 'pending');
  $('#apCount').textContent = pending.length;
  const recent = d.approvals.filter((a) => a.status !== 'pending').slice(0, 5);
  const kids = pending.map((ap) => h('div', { class: 'card' },
    h('div', { class: 'row' }, h('b', {}, ap.agent), h('span', { class: 'badge' }, ap.tool), h('span', { class: 'muted' }, ago(ap.created_at))),
    h('div', { class: 'body clip' }, summarize(ap)),
    h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'ok', onclick: act(() => api('/spaces/' + state.space + '/approvals/' + ap.id + '/approve', {})) }, 'Approve'),
      h('button', { class: 'bad', onclick: act(() => { const note = prompt('Why not? The agent sees this. Optional.') ?? undefined; return api('/spaces/' + state.space + '/approvals/' + ap.id + '/reject', { note }); }) }, 'Reject'))));
  if (!pending.length) kids.push(h('p', { class: 'empty' }, 'Nothing waiting. Supervised agents land here.'));
  for (const ap of recent) kids.push(h('div', { class: 'muted' }, ap.status + ' · ' + ap.agent + ' · ' + ap.tool + (ap.error ? ' (' + ap.error + ')' : '')));
  $('#approvals').replaceChildren(...kids);
}

function renderBrain(d) {
  if (!d.brain.length) { $('#brain').replaceChildren(h('p', { class: 'empty' }, 'Decisions, owners, constraints and open questions land here. Agents propose; you keep.')); return; }
  $('#brain').replaceChildren(...d.brain.map((b) => h('div', { class: 'card', style: b.status === 'proposed' ? 'border-style:dashed' : '' },
    h('div', { class: 'row' }, h('span', { class: 'badge' }, b.kind), b.status === 'kept' ? h('span', { class: 'badge k-result' }, 'kept') : h('span', { class: 'badge k-task' }, 'proposed'),
      h('span', { class: 'muted' }, b.proposed_by)),
    h('div', { class: 'body' }, b.text),
    b.status === 'proposed' ? h('div', { class: 'row', style: 'margin-top:6px' },
      h('button', { class: 'ok', onclick: act(() => api('/spaces/' + state.space + '/brain/' + b.id + '/keep', {})) }, 'Keep'),
      h('button', { class: 'bad', onclick: act(() => api('/spaces/' + state.space + '/brain/' + b.id + '/drop', {})) }, 'Drop'))
      : h('div', { class: 'row', style: 'margin-top:6px' }, h('button', { onclick: act(() => api('/spaces/' + state.space + '/brain/' + b.id + '/drop', {})) }, 'Retire')))));
}

function renderFeed(d) {
  $('#feed').replaceChildren(...d.events.map((e) => h('div', {}, h('b', {}, e.actor.replace(/^(agent|human):/, '')), ' ' + e.action.replace(/:/g, ' ') + ' · ' + ago(e.created_at))));
}

function render() {
  const d = state.data; if (!d) return;
  renderAgents(d); renderPosts(d); renderApprovals(d); renderBrain(d); renderFeed(d);
}

async function refresh() {
  if (!state.token) { askToken(); return; }
  try {
    const { spaces } = await api('/spaces');
    const sel = $('#spaceSel');
    if (!spaces.length) {
      sel.replaceChildren(h('option', {}, 'No spaces yet'));
      $('#agents').replaceChildren(h('p', { class: 'empty' }, 'Create a space to start.'));
      return;
    }
    if (!spaces.some((s) => s.id === state.space)) state.space = spaces[0].id;
    localStorage.setItem('sb_space', state.space);
    sel.replaceChildren(...spaces.map((s) => h('option', { value: s.id, selected: s.id === state.space }, s.name)));
    state.data = await api('/spaces/' + state.space);
    render();
    $('#live').classList.remove('off');
    $('#updated').textContent = 'updated ' + new Date().toLocaleTimeString();
  } catch (e) {
    $('#live').classList.add('off');
    $('#updated').textContent = e.message;
  }
}

$('#spaceSel').addEventListener('change', (e) => { state.space = e.target.value; state.board = 'all'; refresh(); });
$('#tokenBtn').addEventListener('click', askToken);
$('#addAgent').addEventListener('click', () => state.data && addAgentDlg());
$('#newPost').addEventListener('click', () => state.data && newPostDlg());
$('#newSpace').addEventListener('click', act(async () => { const n = prompt('Name the project space'); if (n) { const s = await api('/spaces', { name: n }); state.space = s.id; } }));
$('#addBoard').addEventListener('click', act(async () => { const n = prompt('Board name, for example design or research'); if (n) await api('/spaces/' + state.space + '/boards', { name: n }); }));
$('#addBrain').addEventListener('click', () => {
  const kind = h('select', {}, ...['decision', 'question', 'owner', 'constraint', 'fact'].map((k) => h('option', { value: k }, k)));
  const text = h('textarea', { placeholder: 'For example: We ship v1 on Supabase and Fly.io.' });
  openDlg(h('form', { class: 'stack', onsubmit: act(async () => { await api('/spaces/' + state.space + '/brain', { kind: kind.value, text: text.value }); closeDlg(); }) },
    h('h3', {}, 'Add to the project brain'), kind, text, h('p', { class: 'muted' }, 'What you add is kept straight away.'),
    h('div', { class: 'row' }, h('button', { class: 'primary' }, 'Add'), h('button', { type: 'button', onclick: closeDlg }, 'Cancel'))));
});

refresh();
setInterval(refresh, 3000);
</script>
</body>
</html>`;
