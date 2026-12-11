import { useState } from "react";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { restoreElements } from "@excalidraw/excalidraw/data/restore";

/**
 * 「VS Code」按钮（作业验收 #1、#2）
 *
 * 点击 → 调本站后端 /api/vscode（token 在 Worker 服务端）→ 在画布中央放一个
 * embeddable 元素。
 *
 * 关键设计（验收 #5 刷新持久化）：元素存的 link 是同源的 /api/vscode-frame，
 * 该路由每次被 iframe 加载时都 302 到一条全新的预览链接（机器停了会自动开机）。
 * 所以元素永不过期，页面刷新后依然可用——板上存的是「这是一个 VS Code」这个事实，
 * 而不是会过期的 URL。
 */
export const VsCodeTopRightUI = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI | null;
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!excalidrawAPI) {
    return null;
  }

  const placeVsCode = async () => {
    if (loading) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const r = await fetch("/api/vscode");
      const data = (await r.json()) as { url?: string; error?: string };
      if (!r.ok || !data.url) {
        throw new Error(data.error || `HTTP ${r.status}`);
      }

      // 放在当前视口中心
      const appState = excalidrawAPI.getAppState();
      const centerX = -appState.scrollX + appState.width / 2 / appState.zoom.value;
      const centerY = -appState.scrollY + appState.height / 2 / appState.zoom.value;
      const W = 640;
      const H = 480;

      const restored = restoreElements(
        [
          {
            type: "embeddable" as const,
            id: crypto.randomUUID(),
            x: centerX - W / 2,
            y: centerY - H / 2,
            width: W,
            height: H,
            link: `${window.location.origin}/api/vscode-frame`,
          },
        ],
        null,
      );

      excalidrawAPI.updateScene({
        elements: [...excalidrawAPI.getSceneElementsIncludingDeleted(), ...restored],
      });
      excalidrawAPI.setActiveTool({ type: "selection" });
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-end",
        gap: 4,
        pointerEvents: "auto",
      }}
    >
      <button
        type="button"
        onClick={placeVsCode}
        disabled={loading}
        style={{
          border: "1px solid #b3b3b3",
          borderRadius: 8,
          background: loading ? "#e0e0e0" : "#ff7a50",
          color: "#fff",
          fontWeight: 700,
          padding: "6px 12px",
          cursor: loading ? "wait" : "pointer",
          fontFamily: "inherit",
        }}
        title="Place a cloud VS Code on the canvas"
      >
        {loading ? "启动中…" : "⌘ VS Code"}
      </button>
      {error && (
        <div
          style={{
            maxWidth: 260,
            fontSize: 12,
            color: "#c00",
            textAlign: "right",
            whiteSpace: "pre-wrap",
          }}
        >
          {error}
        </div>
      )}
    </div>
  );
};
