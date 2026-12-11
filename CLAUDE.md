# CLAUDE.md

## Project Structure

Excalidraw is a **monorepo** with a clear separation between the core library and the application:

- **`packages/excalidraw/`** - Main React component library published to npm as `@excalidraw/excalidraw`
- **`excalidraw-app/`** - Full-featured web application (excalidraw.com) that uses the library
- **`packages/`** - Core packages: `@excalidraw/common`, `@excalidraw/element`, `@excalidraw/history`, `@excalidraw/math`, `@excalidraw/utils`
- **`examples/`** - Integration examples (NextJS, browser script)

## Development Workflow

1. **Package Development**: Work in `packages/*` for editor features
2. **App Development**: Work in `excalidraw-app/` for app-specific features
3. **Testing**: Always run `pnpm test:update` before committing
4. **Type Safety**: Use `pnpm test:typecheck` to verify TypeScript

## Development Commands

```bash
pnpm test:typecheck  # TypeScript type checking
pnpm test:update     # Run all tests (with snapshot updates)
pnpm fix             # Auto-fix formatting and linting issues
```

## Architecture Notes

### Package System

- Uses pnpm workspaces for monorepo management
- Internal packages depend on each other via `workspace:*` and resolve to their sources through the `excalidraw-source` export condition (enabled in tsconfig, Vite, Vitest and the esbuild scripts); `publishConfig.exports` holds the published dist exports
- A package can't import itself by name: use relative imports inside a package
- Build system uses esbuild for packages, Vite for the app
- TypeScript throughout with strict configuration

## Lesson 1 作业沉淀的规则（2026-12-11）

- Cloudflare Workers: `run_worker_first` belongs inside the `assets` block, not at top level.
- Embeddable allowlist: in this repo `matchHostname` (packages/element/src/embeddable.ts) checks
  `ALLOWED_DOMAINS` when given a Set, ignoring the set passed in. To allow a custom embeddable
  host with storage/login needs, add it to BOTH `ALLOWED_DOMAINS` and `ALLOW_SAME_ORIGIN`.
- Excalidraw is a PWA: after deploying frontend changes, unregister the service worker and clear
  Cache Storage in the browser before verifying, or you will keep seeing the old build.
- Long-running commands via the sandbox API must use `background: true` (foreground caps at 120s).
- Never store expiring preview URLs in scene elements; store a stable same-origin link that the
  backend redirects (302) to a fresh preview link on every load.
- `OPENLABS_TOKEN` lives only in a Worker secret. Never in code, Git, frontend, or chats.
