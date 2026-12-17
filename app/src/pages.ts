const STYLE = `
  body { font-family: system-ui, sans-serif; margin: 0; background: #1b1d23; color: #e8e6e3; }
  main { max-width: 1000px; margin: 0 auto; padding: 24px; }
  h1 { margin: 0 0 8px; }
  button { font-size: 1.1rem; padding: 10px 20px; border-radius: 8px; border: 0;
           background: #4f8cff; color: white; cursor: pointer; }
  button:disabled, input:disabled { opacity: .45; cursor: not-allowed; }
  .share { background: #262932; padding: 8px 12px; border-radius: 8px;
           font-family: monospace; word-break: break-all; }
  .status { display: inline-block; font-size: .85rem; padding: 2px 10px; border-radius: 999px; background: #3a3d47; }
  .status[data-state="live"] { background: #1f6f43; }
  .status[data-state="offline"] { background: #8a2c2c; }
  form.add { display: flex; gap: 8px; margin-top: 16px; }
  form.add input { flex: 1; font-size: 1rem; padding: 10px; border-radius: 8px;
                   border: 1px solid #3a3d47; background: #15171c; color: inherit; }
  .columns { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-top: 24px; }
  .column { background: #262932; border-radius: 10px; padding: 12px; min-height: 300px; }
  .column h2 { font-size: 1rem; margin: 0 0 8px; }
  .tasks { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
  .task { display: flex; align-items: center; gap: 6px; background: #323643; border-radius: 8px; padding: 8px 10px; }
  .task span { flex: 1; overflow-wrap: anywhere; }
  .task button.move { font-size: .9rem; padding: 4px 10px; background: #4a4f5e; }
  @media (max-width: 700px) { .columns { grid-template-columns: 1fr; } .column { min-height: 120px; } }
`;

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

const NEW_BOARD_BUTTON = `<form method="post" action="/api/boards"><button type="submit">New board</button></form>`;

export function homePage(): string {
  return layout("TavernBoard", `
<h1>TavernBoard</h1>
<p>A shared To Do / Doing / Done board for your gaming group. No accounts.</p>
${NEW_BOARD_BUTTON}`);
}

// id is already validated (letters, digits and dashes only), so it's safe to put in the page.
export function boardPage(id: string, origin: string): string {
  return layout(`${id} - TavernBoard`, `
<h1>TavernBoard</h1>
<p>Share this link with your group:</p>
<p class="share" data-testid="board-url">${origin}/b/${id}</p>
<p><span class="status" id="status" data-testid="status">Connecting...</span></p>
<form class="add" id="add-form">
  <input id="task-title" data-testid="new-task" maxlength="120" placeholder="New task, e.g. Smelt iron" autocomplete="off" disabled>
  <button type="submit" id="add-button" disabled>Add</button>
</form>
<div class="columns">
  <section class="column" data-column="todo"><h2>To Do</h2><ul class="tasks"></ul></section>
  <section class="column" data-column="doing"><h2>Doing</h2><ul class="tasks"></ul></section>
  <section class="column" data-column="done"><h2>Done</h2><ul class="tasks"></ul></section>
</div>
<script>
(function () {
  var boardId = ${JSON.stringify(id)};
  var order = ["todo", "doing", "done"];
  var statusEl = document.getElementById("status");
  var form = document.getElementById("add-form");
  var input = document.getElementById("task-title");
  var addButton = document.getElementById("add-button");
  var ws = null;            // the current live connection (null while reconnecting)
  var live = false;
  var retry = 0;
  var reconnectTimer = null;
  var pingTimer = null;
  var pongTimer = null;

  // Turns editing on or off and updates the status badge.
  function setLive(isLive) {
    live = isLive;
    statusEl.textContent = isLive ? "Live" : "Reconnecting...";
    statusEl.dataset.state = isLive ? "live" : "offline";
    input.disabled = !isLive;
    addButton.disabled = !isLive;
    document.querySelectorAll("button.move").forEach(function (b) { b.disabled = !isLive; });
  }

  function send(msg) {
    if (live && ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  }

  function moveButton(label, toColumn, taskId) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = "move";
    b.textContent = label;
    b.title = "Move to " + toColumn;
    b.disabled = !live;
    b.addEventListener("click", function () { send({ type: "move", id: taskId, column: toColumn }); });
    return b;
  }

  // Draws the whole board. Titles use textContent, so they always show as plain text.
  function render(tasks) {
    order.forEach(function (col, i) {
      var list = document.querySelector('[data-column="' + col + '"] .tasks');
      list.replaceChildren();
      tasks.filter(function (t) { return t.column === col; }).forEach(function (t) {
        var li = document.createElement("li");
        li.className = "task";
        li.dataset.testid = "task";
        var title = document.createElement("span");
        title.textContent = t.title;
        li.append(title);
        if (i > 0) li.append(moveButton("\\u2190", order[i - 1], t.id));
        if (i < order.length - 1) li.append(moveButton("\\u2192", order[i + 1], t.id));
        list.append(li);
      });
    });
  }

  function stopHeartbeat() {
    clearInterval(pingTimer);
    clearTimeout(pongTimer);
  }

  // Every 10 s send "ping"; if no "pong" within 5 s, the connection is dead.
  function startHeartbeat(socket) {
    stopHeartbeat();
    pingTimer = setInterval(function () {
      if (socket.readyState !== 1) return;
      socket.send("ping");
      clearTimeout(pongTimer);
      pongTimer = setTimeout(function () { dropConnection(socket); }, 5000);
    }, 10000);
  }

  // Waits 1, 2, 4, 8, then 10 seconds between attempts.
  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    var delay = Math.min(1000 * Math.pow(2, retry), 10000);
    retry++;
    reconnectTimer = setTimeout(connect, delay);
  }

  // Gives up on a connection right away, instead of waiting for the browser to notice.
  function dropConnection(socket) {
    if (socket !== ws) return; // an old connection we already gave up on
    ws = null;
    stopHeartbeat();
    setLive(false);
    try { socket.close(); } catch (e) {}
    scheduleReconnect();
  }

  function connect() {
    clearTimeout(reconnectTimer);
    var old = ws;
    var proto = location.protocol === "https:" ? "wss:" : "ws:";
    var socket = new WebSocket(proto + "//" + location.host + "/b/" + boardId + "/ws");
    ws = socket;
    if (old) { try { old.close(); } catch (e) {} }

    socket.addEventListener("open", function () {
      if (socket !== ws) return;
      retry = 0;
      setLive(true);
      startHeartbeat(socket);
    });
    socket.addEventListener("message", function (e) {
      if (socket !== ws) return;
      if (e.data === "pong") { clearTimeout(pongTimer); return; }
      var msg = JSON.parse(e.data);
      if (msg.type === "state") render(msg.tasks); // on reconnect this is the catch-up
    });
    socket.addEventListener("close", function () { dropConnection(socket); });
  }

  // The browser tells us when the network goes away or comes back.
  window.addEventListener("offline", function () { if (ws) dropConnection(ws); });
  window.addEventListener("online", function () { retry = 0; connect(); });

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var title = input.value.trim();
    if (title) {
      send({ type: "add", title: title });
      input.value = "";
    }
  });

  connect();
})();
</script>`);
}

export function notFoundPage(): string {
  return layout("Board not found - TavernBoard", `
<h1>Board not found</h1>
<p>This board doesn't exist. Check the link, or start a new one.</p>
${NEW_BOARD_BUTTON}`);
}