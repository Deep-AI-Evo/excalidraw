/**
 * Lesson 2 · 板存储（Durable Object，SQLite 后端）
 *
 * 每块板一个 BoardStore 实例（同板请求路由到同一实例，浏览器轮询立即一致）。
 * 存的是「语义层 typed items」——模型永远不给原始 Excalidraw 字段：
 *   { id: "mcp_...", type: heading|text|list|note|box|code|arrow,
 *     x, y, w, h, text, meta: { from:[x,y], to:[x,y], ... } }
 *
 * 纪律（简报 §4.1）：MCP 只写自己拥有的元素（id 必须以 mcp_ 开头），
 * 人手画的元素id 不带前缀，永不触碰。
 */

const PREFIX = "mcp_";

export class BoardStore {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sql = state.ctx?.sql ?? state.storage?.sql; // SQLite-backed DO
  }

  ensureTables() {
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS items (
         id TEXT PRIMARY KEY,
         type TEXT NOT NULL,
         payload TEXT NOT NULL,
         updated_at INTEGER NOT NULL
       )`,
    );
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
    );
  }

  version() {
    const r = this.sql.exec(`SELECT v FROM meta WHERE k = 'version'`).toArray();
    return r.length ? Number(r[0].v) : 0;
  }

  bumpVersion() {
    const v = this.version() + 1;
    this.sql.exec(
      `INSERT INTO meta (k, v) VALUES ('version', ?)
       ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
      String(v),
    );
    return v;
  }

  listItems() {
    return this.sql
      .exec(`SELECT payload FROM items ORDER BY updated_at, id`)
      .toArray()
      .map((r) => JSON.parse(r.payload));
  }

  upsertItems(items) {
    const now = Date.now();
    let n = 0;
    for (const raw of items) {
      const item = { ...raw };
      if (!item.id) {
        item.id = `${PREFIX}${crypto.randomUUID()}`;
      } else if (!item.id.startsWith(PREFIX)) {
        item.id = PREFIX + item.id; // 强制命名空间：MCP 只碰自己的元素
      }
      if (!item.type) {
        throw new Error("item.type is required");
      }
      this.sql.exec(
        `INSERT INTO items (id, type, payload, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET type = excluded.type,
           payload = excluded.payload, updated_at = excluded.updated_at`,
        item.id,
        String(item.type),
        JSON.stringify(item),
        now,
      );
      n++;
    }
    return n;
  }

  deleteItems(ids) {
    let n = 0;
    for (const id of ids) {
      const safe = id.startsWith(PREFIX) ? id : PREFIX + id;
      this.sql.exec(`DELETE FROM items WHERE id = ?`, safe);
      n++;
    }
    return n;
  }

  clearItems() {
    this.sql.exec(`DELETE FROM items WHERE id LIKE '${PREFIX}%'`);
  }

  async fetch(request) {
    this.ensureTables();
    const url = new URL(request.url);
    const path = url.pathname;

    let body = { ok: true, version: this.version() };

    if (request.method === "GET" && path === "/items") {
      body = { ok: true, version: this.version(), items: this.listItems() };
    } else if (request.method === "PUT" && path === "/items") {
      const { items } = await request.json();
      const count = this.upsertItems(Array.isArray(items) ? items : []);
      body = { ok: true, written: count, version: this.bumpVersion() };
    } else if (request.method === "POST" && path === "/items/delete") {
      const { ids } = await request.json();
      body = { ok: true, deleted: this.deleteItems(Array.isArray(ids) ? ids : []), version: this.bumpVersion() };
    } else if (request.method === "POST" && path === "/items/clear") {
      this.clearItems();
      body = { ok: true, version: this.bumpVersion() };
    } else if (request.method === "GET" && path === "/version") {
      body = { ok: true, version: this.version() };
    } else {
      return new Response(JSON.stringify({ ok: false, error: "not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    });
  }
}
