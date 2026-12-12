import { useState } from "react";

type Msg = { role: "user" | "assistant"; text: string; tools?: string[] };

/**
 * Lesson 2 · 板上聊天框（验收 #1 的交互入口）
 * 输入一句话 → 调 /api/chat（后端作为 MCP 客户端驱动工具）→ 展示回答与工具调用。
 * 密码保存在浏览器 localStorage（fail-closed 的那一半在服务端）。
 */
export const ChatBox = () => {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState(() => localStorage.getItem("board-chat-pw") || "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<Msg[]>([]);
  const [error, setError] = useState("");

  const send = async () => {
    if (busy || !message.trim() || !password) {
      return;
    }
    const text = message.trim();
    setHistory((h) => [...h, { role: "user", text }]);
    setMessage("");
    setBusy(true);
    setError("");
    try {
      const r = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password, message: text }),
      });
      const d = (await r.json()) as { answer?: string; tools?: string[]; error?: string };
      if (!r.ok) {
        throw new Error(d.error || `HTTP ${r.status}`);
      }
      localStorage.setItem("board-chat-pw", password);
      setHistory((h) => [...h, { role: "assistant", text: d.answer || "(无文本回答)", tools: d.tools }]);
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ position: "fixed", right: 18, bottom: 18, zIndex: 99999 }}>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          style={{
            border: "none",
            borderRadius: 24,
            background: "#4a6cff",
            color: "#fff",
            fontSize: 14,
            fontWeight: 700,
            padding: "10px 16px",
            cursor: "pointer",
            boxShadow: "0 6px 18px rgba(0,0,0,.25)",
          }}
        >
          💬 问板
        </button>
      )}
      {open && (
        <div
          style={{
            width: 340,
            maxHeight: 460,
            overflow: "auto",
            background: "#fff",
            color: "#1e1e1e",
            border: "1px solid #d6d6d6",
            borderRadius: 14,
            boxShadow: "0 10px 30px rgba(0,0,0,.3)",
            padding: 12,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", marginBottom: 8 }}>
            <b style={{ fontSize: 14 }}>板上助手（MCP）</b>
            <button
              type="button"
              onClick={() => setOpen(false)}
              style={{ marginLeft: "auto", border: "none", background: "none", cursor: "pointer", fontSize: 14 }}
            >
              ✕
            </button>
          </div>

          {!password && (
            <input
              type="password"
              placeholder="访问口令（CHAT_PASSWORD）"
              onChange={(e) => setPassword(e.target.value)}
              style={{ width: "100%", boxSizing: "border-box", marginBottom: 8, padding: "6px 8px", borderRadius: 8, border: "1px solid #ccc" }}
            />
          )}

          <div style={{ display: "flex", flexDirection: "column", gap: 6, minHeight: 60 }}>
            {history.length === 0 && (
              <div style={{ color: "#8a8e9c", fontSize: 13 }}>
                试试：把 agent 的三个组成部分写到板上并排版
              </div>
            )}
            {history.map((m, i) => (
              <div
                key={i}
                style={{
                  alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                  maxWidth: "92%",
                  background: m.role === "user" ? "#e8efff" : "#f4f4f5",
                  borderRadius: 10,
                  padding: "6px 10px",
                  fontSize: 13,
                  whiteSpace: "pre-wrap",
                }}
              >
                {m.text}
                {!!m.tools?.length && (
                  <div style={{ marginTop: 4, display: "flex", gap: 4, flexWrap: "wrap" }}>
                    {m.tools.map((t) => (
                      <span
                        key={t}
                        style={{
                          fontSize: 11,
                          background: "#dff5e1",
                          color: "#137333",
                          borderRadius: 6,
                          padding: "1px 6px",
                        }}
                      >
                        🛠 {t}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {busy && <div style={{ color: "#8a8e9c", fontSize: 13 }}>思考并调用工具中…</div>}
            {error && <div style={{ color: "#c00", fontSize: 12 }}>{error}</div>}
          </div>

          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
            <input
              value={message}
              placeholder="对板说点什么…"
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  send();
                }
              }}
              style={{ flex: 1, padding: "6px 8px", borderRadius: 8, border: "1px solid #ccc", fontSize: 13 }}
            />
            <button
              type="button"
              onClick={send}
              disabled={busy}
              style={{
                border: "none",
                borderRadius: 8,
                background: busy ? "#bbb" : "#4a6cff",
                color: "#fff",
                padding: "6px 12px",
                cursor: busy ? "wait" : "pointer",
                fontSize: 13,
              }}
            >
              发送
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
