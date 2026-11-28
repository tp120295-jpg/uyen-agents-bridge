// Offline test: fake Trello API in memory, exercise every MCP method.
import worker from "../src/index.js";
import assert from "node:assert/strict";

const db = { lists: [{ id: "L1", name: "Chưa làm" }, { id: "L2", name: "Đang làm" }], labels: [], cards: [], comments: {} };
const BID = "6b0a94a79fa738c53169a8a1";
let n = 0;
const json = (x) => new Response(JSON.stringify(x), { status: 200 });
globalThis.fetch = async function (u, opt) {
  if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
  const url = new URL(u); const p = url.pathname.replace("/1", ""); const q = Object.fromEntries(url.searchParams); const m = opt.method;
  assert.equal(q.key, "k"); assert.equal(q.token, "t");
  if (m === "GET" && p === "/boards/sBDUXwk1") return json({ id: BID });
  if (q.idBoard && q.idBoard !== BID) return new Response("invalid id", { status: 400 });
  if (m === "GET" && p === `/boards/${BID}/lists`) return json(db.lists);
  if (m === "POST" && p === "/lists") { const l = { id: "L" + ++n + "x", name: q.name }; db.lists.push(l); return json(l); }
  if (m === "GET" && p === `/boards/${BID}/labels`) return json(db.labels);
  if (m === "POST" && p === "/labels") { const l = { id: "lab" + ++n, name: q.name }; db.labels.push(l); return json(l); }
  if (m === "POST" && p === "/cards") { const c = { id: "C" + ++n, name: q.name, desc: q.desc, idList: q.idList, labels: q.idLabels.split(",").map((id) => db.labels.find((l) => l.id === id)), shortUrl: "https://trello.com/c/x" }; db.cards.push(c); return json(c); }
  if (m === "GET" && p === `/boards/${BID}/cards`) return json(db.cards);
  let mm;
  if ((mm = p.match(/^\/cards\/(\w+)$/))) {
    const c = db.cards.find((x) => x.id === mm[1]);
    if (m === "PUT") { c.idList = q.idList; return json(c); }
    return json({ ...c, actions: (db.comments[c.id] || []).map((t) => ({ date: "d", data: { text: t } })).reverse() });
  }
  if ((mm = p.match(/^\/cards\/(\w+)\/actions\/comments$/))) { (db.comments[mm[1]] ||= []).push(q.text); return json({}); }
  throw new Error("unexpected " + m + " " + p);
};

const env = { TRELLO_KEY: "k", TRELLO_TOKEN: "t", TRELLO_BOARD_ID: "sBDUXwk1", BRIDGE_SECRET: "s3cret" };
let id = 0;
async function rpc(method, params, path = "/mcp/s3cret") {
  const res = await worker.fetch(new Request("https://x" + path, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) }), env);
  return res.status === 200 ? res.json() : res.status;
}
const call = async (name, args) => { const r = await rpc("tools/call", { name, arguments: args }); assert.ok(!r.result.isError, r.result.content[0].text); return JSON.parse(r.result.content[0].text); };

assert.equal(await rpc("initialize", {}, "/mcp/wrong"), 404);
const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
assert.equal(init.result.serverInfo.name, "uyen-agents-bridge");
assert.equal((await rpc("tools/list")).result.tools.length, 5);

const sent = await call("send_task", { from: "Orchestrator", to: "technician", title: "Fix bug", description: "chi tiết" });
assert.equal(sent.task.status, "todo"); assert.equal(sent.task.to, "technician");
const mine = await call("list_tasks", { agent: "technician" });
assert.equal(mine.count, 1);
assert.equal((await call("list_tasks", { agent: "orchestrator", role: "from" })).count, 1);
assert.equal((await call("list_tasks", { agent: "orchestrator" })).count, 0);
const tid = sent.task.task_id;
await call("update_status", { task_id: tid, status: "doing", agent: "technician", note: "bắt đầu" });
await call("update_status", { task_id: tid, status: "review", agent: "technician", note: "PR #1" }); // creates list
await call("reply_task", { task_id: tid, agent: "orchestrator", message: "ok" });
const t = await call("get_task", { task_id: tid });
assert.equal(t.status, "review");
assert.equal(t.comments.length, 3);
assert.match(t.comments[0].text, /^\[technician\] Chuyển sang "Đang làm": bắt đầu/);
const bad = await rpc("tools/call", { name: "update_status", arguments: { task_id: tid, status: "xx", agent: "a" } });
assert.equal(bad.result.isError, true);
const notif = await worker.fetch(new Request("https://x/mcp/s3cret", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) }), env);
assert.equal(notif.status, 202);
console.log("All tests passed");
