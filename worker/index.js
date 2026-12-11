/**
 * Lesson 1 作业 · 后端 API（白板前端唯一允许调用的服务端接口）
 *
 * 原理（对应简报图 1 的 ②③ 步）：
 *   白板(浏览器,无token) → 本 Worker(/api/*) → OpenLabs 沙箱 API(带 token) → Daytona 机器
 *
 * 接口：
 *   GET /api/health  → { ok }                          探活
 *   GET /api/vscode  → { url, port, expiresAt, usage } 确保机器开着、code-server 在跑，
 *                                                       返回一条新预览链接（1 小时有效）。
 *                                                       前端元素每次打开都重新调它，过期自然解决。
 *
 * 安全约定：
 *   - OPENLABS_TOKEN 是 Worker secret（npx wrangler secret put），只存在服务端，不进代码/Git/前端
 *   - 本接口未做鉴权：拿到你域名的人都能触发开机、共享你的机器和每日 3 小时
 *     （简报「一人一机」坑位说明的既有现实；改进思路见任务日志）
 */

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

/** 调 OpenLabs 沙箱 API。token 只在这里出现。 */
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
    throw new Error(`sandbox ${method} ${path} -> ${r.status} ${data.error || data.message || ""}`);
  }
  return data;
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
  async fetch(request, env) {
    const url = new URL(request.url);

    // wrangler.jsonc 的 run_worker_first 已把 /api/* 送进来；其余路径交还静态资源
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

    if (!env.OPENLABS_TOKEN) {
      return json({ error: "OPENLABS_TOKEN secret 未配置（wrangler secret put）" }, 500);
    }

    if (url.pathname === "/api/health") {
      return json({ ok: true, time: new Date().toISOString() });
    }

    if (url.pathname === "/api/vscode") {
      try {
        await ensureStarted(env);
        await ensureCodeServer(env);
        const p = await call(env, "POST", "/sandbox/preview", { port: 8080 });
        const { usage } = await call(env, "GET", "/sandbox");
        return json({ url: p.url, port: p.port, expiresAt: p.expiresAt, usage: usage ?? null });
      } catch (e) {
        return json({ error: String(e?.message || e) }, 502);
      }
    }

    return json({ error: "not found" }, 404);
  },
};
