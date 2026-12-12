/**
 * Lesson 1 作业 · 后端 API（白板前端唯一允许调用的服务端接口）
 * Lesson 2 起扩展为本白板的 MCP 服务器（/api/mcp）+ 板存储（/api/board）
 *
 * 原理（对应简报图 1 的 ②③ 步）：
 *   白板(浏览器,无token) → 本 Worker(/api/*) → OpenLabs 沙箱 API(带 token) → Daytona 机器
 *
 * 接口：
 *   GET /api/health  → { ok }                          探活
 *   GET /api/vscode  → { url, port, expiresAt, usage } 确保机器开着、code-server 在跑，
 *                                                       返回一条新预览链接（1 小时有效）。
 *                                                       前端元素每次打开都重新调它，过期自然解决。
 *   GET /api/board   → { items, version }              板上 MCP 元素（Lesson 2）
 *   PUT /api/board   → 写入 items（Bearer MCP_KEY）     仅 MCP 服务端调用
 *   POST /api/board/delete|clear（Bearer MCP_KEY）
 *
 * 安全约定：
 *   - OPENLABS_TOKEN / MCP_KEY 是 Worker secret（npx wrangler secret put），只存在服务端
 *   - /api/vscode* 未做鉴权：拿到你域名的人都能触发开机、共享你的机器和每日 3 小时
 *     （简报「一人一机」坑位说明的既有现实；改进思路见任务日志）
 *   - /api/board 的写操作需要 MCP_KEY；浏览器只 GET 轮询
 */

// Durable Object：板存储（Lesson 2）。wrangler 依据这里的导出注册 DO 类。
import { BoardStore } from "./board.js";
// Durable Object：MCP 服务器（Lesson 2，agents 框架处理协议握手/SSE/会话）
import { BoardMCP } from "./mcp.js";
// Lesson 2 · 板上聊天框的后端（自己 /api/mcp 的 MCP 客户端 + DeepSeek 循环）
import { handleChat } from "./chat.js";
export { BoardStore, BoardMCP };

const API = "https://openlabs.live/api/builder-sandbox/v1";
const CODE_SERVER_VERSION = "4.146.0";
const INSTALL_DIR = `$HOME/.local/lib/code-server-${CODE_SERVER_VERSION}-linux-amd64`;
const POLL_INTERVAL_MS = 3000;
const START_TIMEOUT_MS = 300000; // 和官方客户端 wait_until_started 的 300s 一致

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 调 OpenLabs 沙箱 API。token 只在这里出现。非 2xx 抛出带 status/message 的错误。 */
async function call(env, method, path, body) {
  const r = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env.OPENLABS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(
      `sandbox ${method} ${path} -> ${r.status} ${data.error || data.message || ""}`,
    );
    e.status = r.status;
    e.detail = data.message || data.error || "";
    throw e;
  }
  return data;
}

/* 429（每日 3 小时配额用完）时给人看的提示页，含恢复时间。 */
function quotaHtml(detail) {
  const msg = detail || "daily sandbox limit reached";
  const reset = /(\d{2}:\d{2}(:\d{2})?)/.exec(msg)?.[1] ?? "08:00";
  return new Response(
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<body style="font-family:system-ui,sans-serif;background:#06070c;color:#eee8de;` +
      `display:grid;place-items:center;height:100vh;margin:0;text-align:center">` +
      `<div style="max-width:560px;padding:24px">` +
      `<h1 style="font-size:20px">⏳ 今日沙箱配额已用完</h1>` +
      `<p style="line-height:1.7">云机器每天累计可运行 3 小时（平台规则），<br>` +
      `今天的额度已用完，北京时间 <b style="color:#ff7a50">${reset}</b> 起自动恢复` +
      `（UTC 0 点重置）。<br>恢复后<b>刷新本页</b>即可继续，文件都已保留。</p>` +
      `<p style="color:#8a8e9c;font-size:13px">Daily sandbox quota (3 h) exhausted. ` +
      `Resets at 00:00 UTC. Refresh after that — your files are safe.</p>` +
      `<p style="color:#5b6072;font-size:12px">${msg}</p></div></body></html>`,
    { status: 429, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

/** 开机：POST /sandbox 没有就建、停着就开；轮询直到 state === "started"（官方客户端同款逻辑） */
async function ensureStarted(env) {
  await call(env, "POST", "/sandbox", {});
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { sandbox } = await call(env, "GET", "/sandbox");
    if (sandbox?.state === "started") return sandbox;
    if (sandbox && ["deleted", "error", "build_failed"].includes(sandbox.state)) {
      throw new Error(`sandbox state = ${sandbox.state}`);
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error("等待机器启动超时（300s），稍后重试");
}

/** 在机器上跑一条 shell 命令 */
async function exec(env, command, opts = {}) {
  return call(env, "POST", "/sandbox/exec", { command, ...opts });
}

/** 确保 code-server 已安装且在跑（幂等：装过跳过、跑过不重复启动） */
async function ensureCodeServer(env) {
  const V = CODE_SERVER_VERSION;
  const check = await exec(env, `test -d ${INSTALL_DIR} && echo YES || echo NO`);
  if ((check.result || "").trim() !== "YES") {
    const install = await exec(
      env,
      `curl -fsSL -o /tmp/cs.tgz https://github.com/coder/code-server/releases/download/v${V}/code-server-${V}-linux-amd64.tar.gz` +
        ` && mkdir -p ~/.local/lib && tar -xzf /tmp/cs.tgz -C ~/.local/lib`,
      { timeout: 120 },
    );
    if (install.exitCode !== 0) {
      throw new Error("code-server 安装失败: " + (install.result || "").slice(-200));
    }
  }
  const running = await exec(
    env,
    `pgrep -f 'code-server.*--bind-addr 0.0.0.0:8080' >/dev/null && echo YES || echo NO`,
  );
  if ((running.result || "").trim() !== "YES") {
    await exec(env, `${INSTALL_DIR}/bin/code-server --bind-addr 0.0.0.0:8080 --auth none ~`, {
      background: true,
    });
    await sleep(4000); // 给它几秒监听端口
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // wrangler.jsonc 的 run_worker_first 已把 /api/* 送进来；其余路径交还静态资源
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    if (!env.OPENLABS_TOKEN) {
      return json({ error: "OPENLABS_TOKEN secret 未配置（wrangler secret put）" }, 500);
    }

    if (url.pathname === "/api/health") {
      return json({
        ok: true,
        time: new Date().toISOString(),
        lesson2: { mcp: Boolean(env.MCP_KEY), board: Boolean(env.BOARD_STORE) },
      });
    }

    /* ── Lesson 2 · 板存储路由：浏览器 GET 轮询；写操作需要 Bearer MCP_KEY ── */
    if (url.pathname === "/api/board" || url.pathname.startsWith("/api/board/")) {
      if (!env.BOARD_STORE) return json({ error: "BOARD_STORE 未绑定" }, 500);
      const needsAuth = request.method !== "GET";
      if (needsAuth) {
        const given = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
        const expect = env.MCP_KEY || "";
        const a = new TextEncoder().encode(given);
        const b = new TextEncoder().encode(expect);
        const ok =
          a.length === b.length &&
          a.length > 0 &&
          crypto.subtle.timingSafeEqual(a, b);
        if (!ok) return json({ error: "missing or wrong MCP_KEY" }, 401);
      }
      const stub = env.BOARD_STORE.get(env.BOARD_STORE.idFromName("main"));
      const doUrl = new URL(request.url);
      doUrl.hostname = "board-store.internal";
      doUrl.pathname = url.pathname.replace("/api/board", "/items") || "/items";
      return stub.fetch(new Request(doUrl, request));
    }

    /* ── Lesson 2 · MCP 服务器端点：Bearer MCP_KEY 鉴权（无/错 → 401）── */
    if (url.pathname === "/api/mcp") {
      const given = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const expect = env.MCP_KEY || "";
      const a = new TextEncoder().encode(given);
      const b = new TextEncoder().encode(expect);
      const ok =
        a.length === b.length && a.length > 0 && crypto.subtle.timingSafeEqual(a, b);
      if (!ok) return json({ error: "missing or wrong MCP_KEY" }, 401);
      return BoardMCP.serve("/api/mcp").fetch(request, env, ctx);
    }

    /* ── Lesson 2 · 板上聊天框后端（fail-closed）── */
    if (url.pathname === "/api/chat") {
      return handleChat(request, env);
    }

    if (url.pathname === "/api/vscode") {
      try {
        await ensureStarted(env);
        await ensureCodeServer(env);
        const p = await call(env, "POST", "/sandbox/preview", { port: 8080 });
        const { usage } = await call(env, "GET", "/sandbox");
        return json({ url: p.url, port: p.port, expiresAt: p.expiresAt, usage: usage ?? null });
      } catch (e) {
        if (e.status === 429) return quotaHtml(e.detail);
        return json({ error: String(e?.message || e) }, 502);
      }
    }

    /* VS Code 元素在 iframe 里加载的稳定链接：每次都 302 到最新预览链接。
       元素存的是这个地址（永不过期），预览链接 1 小时过期、机器停机的
       问题都在这里解决（验收 #5 刷新持久化的核心）。 */
    if (url.pathname === "/api/vscode-frame") {
      try {
        await ensureStarted(env);
        await ensureCodeServer(env);
        const p = await call(env, "POST", "/sandbox/preview", { port: 8080 });
        return Response.redirect(p.url, 302);
      } catch (e) {
        if (e.status === 429) return quotaHtml(e.detail);
        return json({ error: String(e?.message || e) }, 502);
      }
    }

    return json({ error: "not found" }, 404);
  },
};
