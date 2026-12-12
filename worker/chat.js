/**
 * Lesson 2 · /api/chat —— 板上聊天框的后端
 *
 * 职责（简报 §4.3）：作为自己 /api/mcp 的 MCP 客户端——列出工具、交给模型、
 * model → tool calls → results → model 循环 ≤12 步；钩子/日志走同一条管道；
 * 返回给前端：最终回答 + 调用了哪些工具。
 *
 * 纪律：
 *  - fail-closed：没配 CHAT_PASSWORD 整个端点拒绝；错误密码 401
 *  - 模型密钥（CHAT_MODEL_KEY）只在服务端；浏览器只发 user/assistant 文本
 *  - system prompt 在服务端拼，不接受浏览器传来的 system
 */

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 极简 MCP 客户端调用：兼容 JSON 与 SSE 两种返回，自动记会话 id */
async function mcpCall(origin, env, session, payload) {
  const r = await fetch(`${origin}/api/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${env.MCP_KEY}`,
      ...(session ? { "mcp-session-id": session } : {}),
    },
    body: JSON.stringify(payload),
  });
  const sid = r.headers.get("mcp-session-id");
  const text = await r.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    for (const line of text.split("\n")) {
      const t = line.startsWith("data:") ? line.slice(5).trim() : line.trim();
      if (!t) continue;
      try {
        const j = JSON.parse(t);
        if (j && (j.result || j.error)) {
          data = j;
          break;
        }
      } catch {}
    }
  }
  if (r.status >= 400) {
    throw new Error(`mcp ${payload.method} -> ${r.status}`);
  }
  return { session: session || sid, data };
}

export async function handleChat(request, env) {
  const origin = new URL(request.url).origin;

  // fail-closed：没配 CHAT_PASSWORD 就整体拒绝
  if (!env.CHAT_PASSWORD) {
    return json({ error: "chat disabled: CHAT_PASSWORD is not configured" }, 503);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad json" }, 400);
  }
  if (
    typeof body?.password !== "string" ||
    body.password.length === 0 ||
    typeof body?.message !== "string" ||
    !body.message.trim()
  ) {
    return json({ error: "password and message are required" }, 400);
  }
  const pw = new TextEncoder().encode(String(body.password));
  const expect = new TextEncoder().encode(env.CHAT_PASSWORD);
  const okPw =
    pw.length === expect.length && pw.length > 0 && crypto.subtle.timingSafeEqual(pw, expect);
  if (!okPw) return json({ error: "wrong password" }, 401);

  if (!env.CHAT_MODEL_KEY || !env.CHAT_MODEL_BASE_URL || !env.CHAT_MODEL) {
    return json(
      { error: "chat model not configured (CHAT_MODEL_KEY / CHAT_MODEL_BASE_URL / CHAT_MODEL)" },
      503,
    );
  }

  // ── 作为自己 /api/mcp 的 MCP 客户端 ──
  let session = null;
  let tools = [];
  try {
    const init = await mcpCall(origin, env, session, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "board-chat", version: "1.0.0" },
      },
    });
    session = init.session;
    await sleep(50);
    await mcpCall(origin, env, session, { jsonrpc: "2.0", method: "notifications/initialized" });
    const listed = await mcpCall(origin, env, session, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    tools = (listed.data?.result?.tools || []).map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description || "",
        parameters: t.inputSchema || { type: "object", properties: {} },
      },
    }));
  } catch (e) {
    return json({ error: "mcp handshake failed: " + String(e?.message || e) }, 502);
  }

  const messages = [
    {
      role: "system",
      content:
        "你是智能白板的助手。需要在白板上写字/排版（board_write + board_layout）、" +
        "往云端 VS Code 写文件或跑代码（后续课程会接入）时，调用提供的工具，不要凭空描述结果。" +
        "工具返回后，用一两句简短的中文向用户确认做了什么。用户语言以中文为主。",
    },
    { role: "user", content: String(body.message).slice(0, 2000) },
  ];

  const toolsUsed = [];
  let answer = "";
  for (let step = 0; step < 12; step++) {
    const r = await fetch(env.CHAT_MODEL_BASE_URL.replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${env.CHAT_MODEL_KEY}`,
      },
      body: JSON.stringify({ model: env.CHAT_MODEL, messages, tools, tool_choice: "auto" }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      return json(
        { error: `model error ${r.status}: ${String(d?.error?.message || "").slice(0, 200)}` },
        502,
      );
    }
    const msg = d.choices?.[0]?.message;
    if (!msg) return json({ error: "empty model response" }, 502);

    if (msg.tool_calls?.length) {
      messages.push({
        role: "assistant",
        content: msg.content || "",
        tool_calls: msg.tool_calls,
      });
      for (const c of msg.tool_calls) {
        let resultText = "";
        try {
          const args = JSON.parse(c.function.arguments || "{}");
          const res = await mcpCall(origin, env, session, {
            jsonrpc: "2.0",
            id: 100 + step,
            method: "tools/call",
            params: { name: c.function.name, arguments: args },
          });
          const content = res.data?.result?.content;
          resultText = Array.isArray(content)
            ? content.map((x) => x.text || "").join("\n")
            : JSON.stringify(res.data?.result || {});
          if (!toolsUsed.includes(c.function.name)) toolsUsed.push(c.function.name);
        } catch (e) {
          resultText = "tool error: " + String(e?.message || e);
        }
        messages.push({
          role: "tool",
          tool_call_id: c.id,
          content: String(resultText).slice(0, 4000),
        });
      }
      continue;
    }
    answer = msg.content || "";
    break;
  }

  return json({ answer, tools: toolsUsed, steps: messages.length });
}
