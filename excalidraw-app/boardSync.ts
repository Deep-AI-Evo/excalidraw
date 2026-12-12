import { convertToExcalidrawElements } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

/**
 * Lesson 2 · 板同步：轮询 /api/board，把 MCP 语义元素渲染上白板。
 *
 * 规则（简报 §4.1）：
 *  - 只替换自己拥有的元素（上一轮 MCP 元素 id 集合），人手画的一律不碰
 *  - 版本号没变就跳过；用户正在编辑文字/拖拽时跳过，不打断
 */

type BoardItem = {
  id: string;
  type: "heading" | "text" | "list" | "note" | "box" | "code" | "arrow";
  text?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  meta?: Record<string, unknown>;
};

/** 上一轮 MCP 元素占用的全部 element id（容器 + 绑定文字都在内） */
const lastMcpElementIds = new Set<string>();
let lastVersion = -1;

function itemToSkeletons(it: BoardItem): any[] {
  const w = it.w ?? 380;
  const h = it.h ?? 80;
  const x = it.x ?? 60;
  const y = it.y ?? 60;

  switch (it.type) {
    case "box":
      return [
        {
          id: it.id,
          type: "rectangle",
          x,
          y,
          width: w,
          height: h,
          backgroundColor: "#f4f6ff",
          strokeColor: "#4a6cff",
          strokeWidth: 2,
          label: { text: it.text || "", fontSize: 16, wrap: true },
        },
      ];
    case "note":
      return [
        {
          id: it.id,
          type: "rectangle",
          x,
          y,
          width: w,
          height: h,
          backgroundColor: "#fff9c4",
          strokeColor: "#c9b458",
          strokeWidth: 1,
          label: { text: it.text || "", fontSize: 16, wrap: true },
        },
      ];
    case "code":
      return [
        {
          id: it.id,
          type: "rectangle",
          x,
          y,
          width: w,
          height: h,
          backgroundColor: "#f4f4f5",
          strokeColor: "#5b6072",
          strokeWidth: 1,
          label: { text: it.text || "", fontSize: 13, wrap: true },
        },
      ];
    case "arrow": {
      const meta = (it.meta || {}) as { from?: number[]; to?: number[] };
      const from = Array.isArray(meta.from) ? meta.from : [x, y];
      const to = Array.isArray(meta.to) ? meta.to : [x + 80, y + 24];
      return [
        {
          id: it.id,
          type: "arrow",
          x: from[0],
          y: from[1],
          points: [
            [0, 0],
            [to[0] - from[0], to[1] - from[1]],
          ],
          strokeColor: "#e85555",
          strokeWidth: 2,
        },
      ];
    }
    default: {
      // heading / text / list → 纯文本元素
      let text = it.text || "";
      if (it.type === "heading") {
        text = `【${text}】`;
      }
      if (it.type === "list") {
        text = text
          .split("\n")
          .map((line) => line.replace(/^\s*/, "• "))
          .join("\n");
      }
      return [
        {
          id: it.id,
          type: "text",
          x,
          y,
          text,
          fontSize: it.type === "heading" ? 28 : 16,
          strokeColor: "#1e1e1e",
        },
      ];
    }
  }
}

/** 启动轮询，返回停止函数 */
export function startBoardPolling(
  excalidrawAPI: ExcalidrawImperativeAPI,
  intervalMs = 2000,
): () => void {
  const tick = async () => {
    try {
      const r = await fetch("/api/board");
      const d = (await r.json()) as {
        ok: boolean;
        version: number;
        items?: BoardItem[];
      };
      if (!d.ok || d.version === lastVersion) {
        return;
      }
      const appState = excalidrawAPI.getAppState() as any;
      if (appState.editingTextElement || appState.draggingElement) {
        return; // 用户正在写字/拖拽，这轮不打断，下轮版本号仍在会重试
      }
      lastVersion = d.version;

      const skeletons = (d.items || []).flatMap(itemToSkeletons);
      const converted = convertToExcalidrawElements(skeletons as any);
      const convertedIds = new Set(converted.map((e) => e.id));

      // 只移除上一轮 MCP 元素，其余（手画、VS Code 元素）原样保留
      const kept = excalidrawAPI
        .getSceneElementsIncludingDeleted()
        .filter((e) => !lastMcpElementIds.has(e.id));

      excalidrawAPI.updateScene({ elements: [...kept, ...converted] });

      lastMcpElementIds.clear();
      converted.forEach((e) => lastMcpElementIds.add(e.id));
    } catch {
      // 网络抖动忽略，下个轮询再试
    }
  };

  void tick();
  const timer = window.setInterval(tick, intervalMs);
  return () => window.clearInterval(timer);
}
