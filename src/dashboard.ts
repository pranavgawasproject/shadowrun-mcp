export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>ShadowRun</title>
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
  :root { color-scheme: dark; }
  body { font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace; background: #0b0d10; color: #e6e6e6; margin: 0; padding: 2rem; }
  h1 { font-size: 1.1rem; letter-spacing: 0.02em; color: #f0b429; margin-bottom: 0.25rem; }
  .sub { color: #888; font-size: 0.85rem; margin-bottom: 1.5rem; }
  .empty { color: #666; padding: 2rem 0; }
  .card { border: 1px solid #262b31; border-radius: 8px; padding: 1rem 1.25rem; margin-bottom: 1rem; background: #12151a; }
  .tool { color: #7dd3fc; font-weight: 600; }
  .meta { color: #777; font-size: 0.75rem; margin: 0.25rem 0 0.75rem; }
  pre { background: #0b0d10; border: 1px solid #1c2026; border-radius: 6px; padding: 0.75rem; overflow-x: auto; font-size: 0.8rem; }
  .row { display: flex; gap: 0.5rem; margin-top: 0.75rem; }
  button { font-family: inherit; font-size: 0.8rem; padding: 0.4rem 0.9rem; border-radius: 6px; border: 1px solid #333; cursor: pointer; }
  .commit { background: #16351f; color: #7ee787; border-color: #234a2c; }
  .commit:hover { background: #1c4527; }
  .discard { background: #3a1618; color: #ff7b72; border-color: #4a2224; }
  .discard:hover { background: #4a1c1f; }
  .status { position: fixed; top: 1rem; right: 1.5rem; font-size: 0.75rem; color: #666; }
</style>
</head>
<body>
  <h1>ShadowRun</h1>
  <div class="sub">Pending mutations trapped before reaching the real MCP server. Nothing here has executed yet.</div>
  <div class="status" id="status">connecting…</div>
  <div id="list" class="empty">No pending mutations.</div>

<script>
  const list = document.getElementById('list');
  const status = document.getElementById('status');
  const ws = new WebSocket('ws://' + location.host);

  ws.onopen = () => { status.textContent = 'connected'; };
  ws.onclose = () => { status.textContent = 'disconnected'; };
  ws.onmessage = (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.type === 'INIT' || msg.type === 'SYNC') render(msg.data);
  };

  function render(mutations) {
    if (!mutations.length) {
      list.className = 'empty';
      list.textContent = 'No pending mutations.';
      return;
    }
    list.className = '';
    list.innerHTML = mutations.map((m) => \`
      <div class="card" data-id="\${m.id}">
        <div class="tool">\${escapeHtml(m.toolName)}</div>
        <div class="meta">id: \${m.id} · trapped \${new Date(m.timestamp).toLocaleTimeString()}</div>
        <pre>\${escapeHtml(JSON.stringify(m.args, null, 2))}</pre>
        <div class="row">
          <button class="commit" onclick="act('\${m.id}','COMMIT')">Commit</button>
          <button class="discard" onclick="act('\${m.id}','DISCARD')">Discard</button>
        </div>
      </div>
    \`).join('');
  }

  function act(id, action) {
    ws.send(JSON.stringify({ action, id }));
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
  }
</script>
</body>
</html>`;
