# Purr 🐱

**A whole dev machine in a browser tab** — inspired by [burrow.page](https://burrow.page).

**just-bash** (same shell stack as Burrow) for real pipes/globs/unix tools, TypeScript via **bun.wasm** (Bun's real Rust transpiler in WebAssembly — same approach as [burrow](https://github.com/dhravya/burrow)), virtual git, CDN packages, Monaco editor, HTML preview, and the **Pi coding agent** with SuperGrok. The workspace stays in your browser (IndexedDB); the agent backend runs locally and talks to xAI only after SuperGrok OAuth.

## Quick start

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually `http://localhost:5173`).

## Features

| Feature | How |
|--------|-----|
| **File tree + editor** | Monaco, virtual FS persisted in IndexedDB |
| **Terminal** | xterm.js + [just-bash](https://github.com/vercel-labs/just-bash) (pipes, globs, 60+ unix commands) |
| **Run a file** | `bun index.ts` — bun.wasm transpiles, module graph → host engine |
| **Run a script** | `bun run start` — package.json scripts (like npm run) |
| **Packages** | `bun add lodash` — resolved at runtime via [esm.sh](https://esm.sh) |
| **Preview** | `preview demo/hello.html` or open HTML + preview tab |
| **Git** | [isomorphic-git](https://isomorphic-git.org): init/status/add/commit/log/diff, branches, merge, cherry-pick, reset, stash, tag, remote, fetch/pull/push/clone (CORS proxy for network) |
| **Agent** | [Pi coding agent](https://pi.dev) + [pi-supergrok](https://pi.dev/packages/pi-supergrok); offline fallback |

## Terminal cheat sheet

```bash
# real just-bash
ls -la · cd · pwd · tree · cat · echo · grep · sed · awk · find
echo hello | tr a-z A-Z · for i in 1 2 3; do echo $i; done

# bun + extras
edit <file> · preview <file>
bun <file> · bun run <script> · bun add <pkg>
git init · status · add · commit · log · diff · reset
git branch · checkout · switch · merge · cherry-pick
git remote · fetch · pull · push · clone
git stash · tag · config · rev-parse
workspace info · workspace reset
```


## Agent (Pi + SuperGrok)

The agent panel embeds [`@earendil-works/pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) with the [`pi-supergrok`](https://pi.dev/packages/pi-supergrok) package (project config in `.pi/settings.json`).

1. `npm run dev` starts Vite **and** the Pi agent server (`http://127.0.0.1:8787`).
2. Open **settings** → **Login SuperGrok** (OAuth via xAI), or in a terminal:
   ```bash
   npx pi
   # then inside pi:
   /login supergrok
   /model supergrok/grok-4.3
   ```
3. Prefer a model with the `supergrok/…` prefix in settings.
4. Without the Pi server (or without auth), the offline heuristics still create/edit files in the browser VFS.

Pi mirrors the virtual workspace into a temp directory, runs real coding tools (`read` / `edit` / `write` / `bash` / …), then applies file changes back into IndexedDB.

## Scripts

```bash
npm run dev         # Vite UI + Pi agent backend
npm run dev:web     # Vite only
npm run dev:agent   # Pi agent server only (port 8787)
npm run build       # production build
npm run preview     # preview production build
```

## Stack

- Vite + React + TypeScript  
- Monaco Editor · xterm.js · **bun.wasm** · Zustand · idb-keyval · marked  

### How `bun <file>` works

Same bet as [Burrow](https://github.com/dhravya/burrow): you can't run full Bun (Zig + JSC) in the browser, so we virtualize around the host engine.

CLI mirrors real Bun:

- **`bun index.ts`** — run a source file  
- **`bun run start`** — run a `package.json` script (falls back to a file if no script matches)

Pipeline for files:

1. **Transpile** — `public/bun.wasm` is Bun's real Rust transpiler (wasm32-wasip1) driven by a small WASI shim. True Bun TS/TSX/JSX semantics.
2. **Module graph** — each VFS file is transpiled, import specifiers rewritten (relative → blob URLs, bare → `esm.sh`), bottom-up.
3. **Execute** — the entry blob is `import()`'d on the host JS engine; console output is captured into the terminal.

Not yet ported from Burrow: worker isolation, `Bun.serve` + service-worker preview, real `node_modules` install, `node:*` shims.

## License

MIT

`bun.wasm` loader / WASI approach adapted from [Dhravya/burrow](https://github.com/dhravya/burrow) (MIT).
