/** Seed files for a fresh Purr workspace */

export const DEMO_FILES: Record<string, string> = {
  'README.md': `# Purr

A whole dev machine in this browser tab.  
**just-bash** (pipes, globs, unix tools), TypeScript via **bun.wasm** (Bun's real transpiler), virtual git, packages, and a local coding agent — **phones home to nobody**.

## Quick start

\`\`\`bash
ls -la
cat README.md
echo hello | tr a-z A-Z
bun index.ts
bun run start
edit greet.ts
\`\`\`

## Commands

| Command | Description |
|---------|-------------|
| Standard unix | \`ls\`, \`grep\`, \`sed\`, \`awk\`, \`find\`, pipes, globs (just-bash) |
| \`bun <file>\` | Run a TS/JS file (bun.wasm) |
| \`bun run <script>\` | Run a package.json script |
| \`bun add <pkg>\` | Register a package (CDN-backed via esm.sh) |
| \`git init / status / add / commit / log\` | Real git via isomorphic-git |
| \`edit <file>\` | Open a file in the editor |
| \`preview <file>\` | Open HTML in the preview pane |
| \`workspace info \\| reset\` | Workspace utilities |

## Agent

Open the **agent** panel on the right. It runs the **Pi coding agent** with **SuperGrok** ([pi-supergrok](https://pi.dev/packages/pi-supergrok)).

1. \`npm run dev\` (starts Vite + Pi backend)
2. Settings → **Login SuperGrok** (or \`npx pi\` → \`/login supergrok\`)
3. Offline heuristics still work without the server
`,

  'index.ts': `import { greet } from "./greet";

const name = "world";
console.log(greet(name));
console.log("🐱 Purr is running in your browser.");
`,

  'greet.ts': `/** A tiny greeter used by the demo entrypoint. */
export function greet(name: string): string {
  return \`Hello, \${name}! Welcome to Purr.\`;
}

export function farewell(name: string): string {
  return \`Goodbye, \${name}. Come back soon.\`;
}
`,

  'package.json': `{
  "name": "purr-demo",
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "start": "bun index.ts"
  },
  "dependencies": {}
}
`,

  'demo/counter.ts': `/** Simple counter demo — open preview after running. */

export class Counter {
  private value = 0;

  constructor(initial = 0) {
    this.value = initial;
  }

  inc() {
    this.value++;
    return this.value;
  }

  dec() {
    this.value--;
    return this.value;
  }

  get() {
    return this.value;
  }
}

const c = new Counter(0);
console.log("start:", c.get());
console.log("inc:", c.inc());
console.log("inc:", c.inc());
console.log("dec:", c.dec());
`,

  'demo/hello.html': `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Purr Preview</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: "Inter", system-ui, sans-serif;
      background: radial-gradient(ellipse at 30% 20%, #1a1410 0%, #0c0c0e 60%);
      color: #f5f0e8;
    }
    .card {
      text-align: center;
      padding: 2.5rem 3rem;
      border: 1px solid #2a241c;
      border-radius: 16px;
      background: #12110f;
      box-shadow: 0 20px 60px rgba(0,0,0,0.5);
    }
    h1 { font-size: 1.75rem; margin-bottom: 0.5rem; }
    p { color: #a89880; margin-bottom: 1.5rem; }
    button {
      background: #f0a050;
      color: #0c0c0e;
      border: none;
      padding: 0.65rem 1.4rem;
      border-radius: 8px;
      font-weight: 600;
      cursor: pointer;
      font-size: 0.95rem;
    }
    button:hover { filter: brightness(1.08); }
    #count { font-variant-numeric: tabular-nums; color: #f0a050; }
  </style>
</head>
<body>
  <div class="card">
    <h1>🐱 Purr</h1>
    <p>A whole dev machine in this browser tab.</p>
    <button id="btn">Clicked <span id="count">0</span> times</button>
  </div>
  <script>
    let n = 0;
    document.getElementById("btn").onclick = () => {
      n++;
      document.getElementById("count").textContent = String(n);
    };
  </script>
</body>
</html>
`,

  'purr.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120" fill="none">
  <rect width="200" height="120" rx="12" fill="#0c0c0e"/>
  <path d="M70 55c-8-16-4-32 4-36 4 12 8 20 12 24M130 55c8-16 4-32-4-36-4 12-8 20-12 24" stroke="#f0a050" stroke-width="3" stroke-linecap="round"/>
  <ellipse cx="100" cy="68" rx="28" ry="24" fill="#f0a050"/>
  <circle cx="90" cy="64" r="3.5" fill="#0c0c0e"/>
  <circle cx="110" cy="64" r="3.5" fill="#0c0c0e"/>
  <path d="M96 76c2 3 6 3 8 0" stroke="#0c0c0e" stroke-width="2" stroke-linecap="round"/>
  <text x="100" y="108" text-anchor="middle" fill="#a89880" font-family="system-ui" font-size="11">purr</text>
</svg>
`,
};

export const DEMO_TREE_HINT = [
  'demo/',
  '  counter.ts',
  '  hello.html',
  'greet.ts',
  'index.ts',
  'package.json',
  'purr.svg',
  'README.md',
];
