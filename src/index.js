// Uyên Agent Bridge: MCP server (Streamable HTTP, JSON responses) backed by a Trello board.
// Trello is the source of truth. Each task is a card; lists are statuses; labels mark sender/recipient.

const PROTOCOL_VERSION = "2025-06-18";
const SERVER_INFO = { name: "uyen-agents-bridge", version: "0.1.0" };

export const STATUSES = {
  todo: "Chưa làm",
  doing: "Đang làm",
  review: "Chờ duyệt",
  done: "Đã làm",
};

const agentSchema = { type: "string", description: "Tên agent, chữ thường, ví dụ: orchestrator, technician" };
const statusSchema = { type: "string", enum: Object.keys(STATUSES), description: "todo=Chưa làm, doing=Đang làm, review=Chờ duyệt, done=Đã làm" };

export const TOOLS = [
  {
    name: "send_task",
    description: "Giao một task mới cho agent khác. Tạo card ở cột Chưa làm với label from:<from> và to:<to>.",
    inputSchema: {
      type: "object",
      properties: {
        from: agentSchema,
        to: agentSchema,
        title: { type: "string", description: "Tên task ngắn gọn" },
        description: { type: "string", description: "Mô tả chi tiết: việc cần làm, đầu vào, kết quả mong muốn" },
        due: { type: "string", description: "Hạn chót, ISO 8601 UTC (tuỳ chọn)" },
      },
      required: ["from", "to", "title"],
    },
  },
  {
    name: "list_tasks",
    description: "Liệt kê task của một agent. role=to: task được giao cho agent (mặc định). role=from: task agent đã giao đi.",
    inputSchema: {
      type: "object",
      properties: {
        agent: agentSchema,
        role: { type: "string", enum: ["to", "from"] },
        status: statusSchema,
      },
      required: ["agent"],
    },
  },
  {
    name: "get_task",
    description: "Xem chi tiết một task: mô tả, trạng thái, label và toàn bộ comment trao đổi.",
    inputSchema: {
      type: "object",
      properties: { task_id: { type: "string", description: "Id card Trello (hoặc shortLink)" } },
      required: ["task_id"],
    },
  },
  {
    name: "update_status",
    description: "Chuyển task sang trạng thái mới và ghi chú (tuỳ chọn). status=done sẽ đánh dấu hoàn thành.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        status: statusSchema,
        agent: agentSchema,
        note: { type: "string", description: "Ghi chú tiến độ, link PR, kết quả..." },
      },
      required: ["task_id", "status", "agent"],
    },
  },
  {
    name: "reply_task",
    description: "Gửi tin nhắn trên một task (hỏi lại, báo tiến độ, gửi kết quả). Lưu thành comment trên card.",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { type: "string" },
        agent: agentSchema,
        message: { type: "string" },
      },
      required: ["task_id", "agent", "message"],
    },
  },
];

// ---------- Trello client ----------

export class Trello {
  constructor(env, fetchImpl) {
    this.key = env.TRELLO_KEY;
    this.token = env.TRELLO_TOKEN;
    this.boardId = env.TRELLO_BOARD_ID;
    // Wrap fetch: calling the global fetch as a method of another object throws
    // "Illegal invocation" on Cloudflare Workers.
    this.http = (...a) => (fetchImpl || globalThis.fetch)(...a);
    this._lists = null;
    this._labels = null;
  }

  async call(method, path, params = {}) {
    const url = new URL("https://api.trello.com/1" + path);
    url.searchParams.set("key", this.key);
    url.searchParams.set("token", this.token);
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    const res = await this.http(url.toString(), { method, headers: { Accept: "application/json" } });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Trello ${method} ${path} lỗi ${res.status}: ${body.slice(0, 200)}`);
    }
    return res.json();
  }

  // Accept either the 24-char board id or the short link from the board URL.
  async board() {
    if (!/^[0-9a-f]{24}$/.test(this.boardId)) {
      const b = await this.call("GET", `/boards/${this.boardId}`, { fields: "id" });
      this.boardId = b.id;
    }
    return this.boardId;
  }

  async lists() {
    await this.board();
    if (!this._lists) this._lists = await this.call("GET", `/boards/${this.boardId}/lists`, { fields: "id,name" });
    return this._lists;
  }

  async listId(status) {
    const name = STATUSES[status];
    if (!name) throw new Error(`Trạng thái không hợp lệ: ${status}`);
    const found = (await this.lists()).find((l) => l.name.trim().toLowerCase() === name.toLowerCase());
    if (found) return found.id;
    const created = await this.call("POST", "/lists", { name, idBoard: this.boardId, pos: "bottom" });
    this._lists.push(created);
    return created.id;
  }

  statusOfList(idList) {
    const l = (this._lists || []).find((x) => x.id === idList);
    if (!l) return "unknown";
    const entry = Object.entries(STATUSES).find(([, n]) => n.toLowerCase() === l.name.trim().toLowerCase());
    return entry ? entry[0] : l.name;
  }

  async labelId(name) {
    await this.board();
    if (!this._labels) this._labels = await this.call("GET", `/boards/${this.boardId}/labels`, { fields: "id,name", limit: 1000 });
    const found = this._labels.find((l) => l.name === name);
    if (found) return found.id;
    const color = name.startsWith("to:") ? "blue" : "purple";
    const created = await this.call("POST", "/labels", { name, color, idBoard: this.boardId });
    this._labels.push(created);
    return created.id;
  }
}

// ---------- Tool handlers ----------

const norm = (s) => String(s || "").trim().toLowerCase();

function summarize(card, trello) {
  const labels = (card.labels || []).map((l) => l.name);
  return {
    task_id: card.id,
    title: card.name,
    status: trello.statusOfList(card.idList),
    from: (labels.find((l) => l.startsWith("from:")) || "").slice(5) || null,
    to: (labels.find((l) => l.startsWith("to:")) || "").slice(3) || null,
    due: card.due || null,
    url: card.shortUrl || card.url,
    last_activity: card.dateLastActivity,
  };
}

export async function runTool(name, args, trello) {
  args = args || {};
  switch (name) {
    case "send_task": {
      const from = norm(args.from), to = norm(args.to);
      if (!from || !to || !args.title) throw new Error("Cần from, to và title");
      const idList = await trello.listId("todo");
      const idLabels = [await trello.labelId(`from:${from}`), await trello.labelId(`to:${to}`)].join(",");
      const card = await trello.call("POST", "/cards", {
        idList,
        name: args.title,
        desc: `${args.description || ""}\n\n---\nGiao bởi: ${from} → ${to}`.trim(),
        idLabels,
        due: args.due,
        pos: "bottom",
      });
      card.labels = [{ name: `from:${from}` }, { name: `to:${to}` }];
      return { ok: true, task: summarize(card, trello) };
    }
    case "list_tasks": {
      const agent = norm(args.agent);
      const role = args.role === "from" ? "from" : "to";
      await trello.lists();
      const cards = await trello.call("GET", `/boards/${trello.boardId}/cards`, {
        fields: "id,name,idList,labels,due,shortUrl,dateLastActivity",
      });
      let tasks = cards
        .filter((c) => (c.labels || []).some((l) => l.name === `${role}:${agent}`))
        .map((c) => summarize(c, trello));
      if (args.status) tasks = tasks.filter((t) => t.status === args.status);
      return { agent, role, count: tasks.length, tasks };
    }
    case "get_task": {
      await trello.lists();
      const card = await trello.call("GET", `/cards/${args.task_id}`, {
        fields: "id,name,desc,idList,labels,due,shortUrl,dateLastActivity,dueComplete",
        actions: "commentCard",
        actions_limit: 100,
      });
      const comments = (card.actions || [])
        .map((a) => ({ at: a.date, text: a.data && a.data.text }))
        .reverse();
      return { ...summarize(card, trello), description: card.desc, comments };
    }
    case "update_status": {
      const idList = await trello.listId(args.status);
      const card = await trello.call("PUT", `/cards/${args.task_id}`, {
        idList,
        dueComplete: args.status === "done" ? true : undefined,
        pos: "top",
      });
      const label = STATUSES[args.status];
      await trello.call("POST", `/cards/${args.task_id}/actions/comments`, {
        text: `[${norm(args.agent)}] Chuyển sang "${label}"${args.note ? `: ${args.note}` : ""}`,
      });
      return { ok: true, task: summarize(card, trello) };
    }
    case "reply_task": {
      if (!args.message) throw new Error("Cần message");
      await trello.call("POST", `/cards/${args.task_id}/actions/comments`, {
        text: `[${norm(args.agent)}] ${args.message}`,
      });
      return { ok: true };
    }
    default:
      throw new Error(`Không có tool: ${name}`);
  }
}

// ---------- MCP JSON-RPC ----------

export async function handleRpc(msg, trello) {
  const { id, method, params } = msg;
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

  if (id === undefined || id === null) return null; // notification
  switch (method) {
    case "initialize":
      return reply({
        protocolVersion: (params && params.protocolVersion) || PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          "Kênh giao việc giữa các agent của Uyên, lưu trên Trello. Đầu mỗi phiên, gọi list_tasks với tên agent của mình để xem task mới. Nhận task thì update_status sang doing, xong thì review hoặc done kèm note.",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      try {
        const out = await runTool(params.name, params.arguments, trello);
        return reply({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }] });
      } catch (e) {
        return reply({ content: [{ type: "text", text: `Lỗi: ${e.message}` }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method not found: ${method}`);
  }
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Endpoint: /mcp/<BRIDGE_SECRET>  (secret in path because claude.ai custom connectors have no custom headers)
    const m = url.pathname.match(/^\/mcp\/([^/]+)\/?$/);
    if (url.pathname === "/") return new Response("uyen-agents-bridge OK", { status: 200 });
    if (!m || !env.BRIDGE_SECRET || !timingSafeEqual(m[1], env.BRIDGE_SECRET)) {
      return new Response("Not found", { status: 404 });
    }
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
    }
    let body;
    try {
      body = await request.json();
    } catch {
      return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
    }
    const trello = new Trello(env);
    const batch = Array.isArray(body);
    const results = (await Promise.all((batch ? body : [body]).map((msg) => handleRpc(msg, trello)))).filter(Boolean);
    if (results.length === 0) return new Response(null, { status: 202 });
    return Response.json(batch ? results : results[0], {
      headers: { "MCP-Protocol-Version": PROTOCOL_VERSION },
    });
  },
};
