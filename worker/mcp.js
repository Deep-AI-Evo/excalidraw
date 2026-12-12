/**
 * Lesson 2 · /api/mcp —— 本白板自己的 MCP 服务器
 *
 * 基于 Cloudflare agents 框架的 McpAgent（Durable Object，协议握手/SSE/会话
 * 由它处理）+ MCP 官方 TypeScript SDK 注册工具。
 *
 * 工具集（语义层，简报 §4.1：模型永远不碰原始 Excalidraw 字段）：
 *   board_read                      读取全部 MCP 元素
 *   board_write                     新增/更新语义元素（坐标可省略，交给 board_layout）
 *   board_delete / board_clear      删除 / 清空（只影响 mcp_ 前缀元素）
 *   board_layout                    重新排版（document / grid / flow）
 *
 * 鉴权在 index.js 的路由层：Bearer MCP_KEY（常量时间比较），无/错密钥 401。
 */
import { McpAgent } from "agents/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/** Worker 内部直连板存储 DO（不走 /api/board，省一层鉴权） */
async function boardFetch(env, method, path, body) {
  const stub = env.BOARD_STORE.get(env.BOARD_STORE.idFromName("main"));
  const r = await stub.fetch(`https://board-store.internal${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.ok === false) {
    throw new Error(data.error || `board ${method} ${path} -> ${r.status}`);
  }
  return data;
}

const itemShape = {
  type: z
    .enum(["heading", "text", "list", "note", "box", "code", "arrow"])
    .describe("语义元素类型"),
  text: z.string().optional().describe("文本内容（arrow 可为空）"),
  x: z.number().optional().describe("左上角 x（省略则交给 board_layout）"),
  y: z.number().optional().describe("左上角 y"),
  w: z.number().optional().describe("宽度"),
  h: z.number().optional().describe("高度"),
  meta: z
    .record(z.string(), z.any())
    .optional()
    .describe("附加字段（如 arrow 的 from/to 坐标）"),
};

export class BoardMCP extends McpAgent {
  server = new McpServer({ name: "deepaievo-board", version: "1.0.0" });

  async init() {
    const env = this.env;

    this.server.tool(
      "board_read",
      "读取白板上的全部 MCP 元素（id/类型/文本/位置/尺寸）",
      {},
      async () => {
        const d = await boardFetch(env, "GET", "/items");
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ version: d.version, items: d.items }, null, 1),
            },
          ],
        };
      },
    );

    this.server.tool(
      "board_write",
      "在白板上新增或更新语义元素（一次多个）。坐标可省略——省略时调用 board_layout 排版",
      { items: z.array(z.object(itemShape)).describe("要写入的元素列表") },
      async ({ items }) => {
        const d = await boardFetch(env, "PUT", "/items", { items });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                written: d.written,
                boardVersion: d.version,
                ids: items.map((it) => it.id || "(auto mcp_ id)"),
                hint: "如未给坐标，请接着调用 board_layout 让板面不重叠",
              }),
            },
          ],
        };
      },
    );

    this.server.tool(
      "board_delete",
      "按 id 从白板删除元素",
      { ids: z.array(z.string()).describe("要删除的元素 id 列表") },
      async ({ ids }) => {
        const d = await boardFetch(env, "POST", "/items/delete", { ids });
        return {
          content: [{ type: "text", text: `deleted ${d.deleted}, board version ${d.version}` }],
        };
      },
    );

    this.server.tool(
      "board_clear",
      "清空白板上全部 MCP 元素（不影响人手画的内容）",
      {},
      async () => {
        const d = await boardFetch(env, "POST", "/items/clear");
        return {
          content: [{ type: "text", text: `cleared, board version ${d.version}` }],
        };
      },
    );

    this.server.tool(
      "board_layout",
      "重新排版全部 MCP 元素，保证互不重叠。mode: document=文档流自上而下（默认）、grid=等宽网格、flow=卡片三列流",
      { mode: z.enum(["document", "grid", "flow"]).default("document") },
      async ({ mode }) => {
        const { items } = await boardFetch(env, "GET", "/items");
        const placed = layoutItems(items, mode);
        for (const it of placed) {
          await boardFetch(env, "PUT", "/items", { items: [it] });
        }
        return {
          content: [
            { type: "text", text: `layout "${mode}" applied to ${placed.length} items` },
          ],
        };
      },
    );
  }
}

/** 语义排版（L2-1c 细化）：三种模式，服务端量文本算坐标，保证不重叠 */
export function layoutItems(items, mode) {
  const MARGIN = 60;
  const GAP = 28;
  const estimateH = (it) => {
    if (it.h) return it.h;
    const lines = Math.max(1, Math.ceil((it.text || "").length / 26));
    return it.type === "heading" ? 48 : Math.max(64, lines * 26 + 28);
  };
  const estimateW = (it) => it.w || (it.type === "heading" ? 560 : 380);

  if (mode === "grid") {
    const W = 380;
    const COLS = 3;
    const colH = [0, 0, 0];
    return items.map((it, i) => {
      const c = i % COLS;
      const x = MARGIN + c * (W + GAP);
      const y = MARGIN + colH[c];
      const h = estimateH(it);
      colH[c] += h + GAP;
      return { ...it, x, y, w: it.w || W, h };
    });
  }

  if (mode === "flow") {
    const CARD = 340;
    const COLS = 3;
    const colH = [0, 0, 0];
    return items.map((it, i) => {
      const c = i % COLS;
      const x = MARGIN + c * (CARD + GAP);
      const y = MARGIN + colH[c];
      const h = estimateH(it);
      colH[c] += h + GAP;
      return { ...it, x, y, w: CARD, h };
    });
  }

  // document（默认）：标题通栏，其余按文本量估算高度，自上而下
  let y = MARGIN;
  return items.map((it) => {
    const h = estimateH(it);
    const placed = {
      ...it,
      x: MARGIN,
      y,
      w: it.type === "heading" ? Math.max(it.w || 560, estimateW(it)) : estimateW(it),
      h,
    };
    y += h + (it.type === "heading" ? 20 : GAP);
    return placed;
  });
}
