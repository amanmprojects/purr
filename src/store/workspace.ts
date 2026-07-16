import { create } from 'zustand';
import { vfs, WORKSPACE_ROOT } from '../lib/vfs';
import type { AgentMessage } from '../lib/agent';

export type BottomTab = 'terminal' | 'console' | 'preview';

interface WorkspaceState {
  ready: boolean;
  openFiles: string[];
  activeFile: string | null;
  dirty: Record<string, boolean>;
  /** In-memory content for open editors (path → content) */
  fileContents: Record<string, string>;
  /** Paths currently loading from VFS */
  loadingFiles: Record<string, boolean>;
  bottomTab: BottomTab;
  bottomPanelOpen: boolean;
  agentOpen: boolean;
  agentMessages: AgentMessage[];
  agentBusy: boolean;
  previewHtml: string | null;
  previewPath: string | null;
  running: boolean;
  settingsOpen: boolean;
  fileTick: number;
  terminalFocusToken: number;

  init: () => Promise<void>;
  openFile: (path: string) => void;
  closeFile: (path: string) => void;
  setActiveFile: (path: string | null) => void;
  saveFile: (path: string, content?: string) => Promise<void>;
  saveActiveFile: () => Promise<void>;
  /** Write dirty editor buffers into the VFS so the shell runner sees latest code. */
  flushOpenFiles: () => Promise<void>;
  markDirty: (path: string, dirty: boolean) => void;
  setFileContent: (path: string, content: string) => void;
  setBottomTab: (tab: BottomTab) => void;
  setBottomPanelOpen: (open: boolean) => void;
  toggleBottomPanel: () => void;
  setAgentOpen: (open: boolean) => void;
  pushAgentMessage: (msg: AgentMessage) => void;
  updateLastAssistant: (content: string) => void;
  setAgentBusy: (busy: boolean) => void;
  setPreview: (path: string | null, html?: string) => void;
  setRunning: (running: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  refreshFiles: () => void;
  focusTerminal: () => void;
  /** Reload a file from VFS only if it is not dirty. */
  reloadFromVfsIfClean: (path: string) => Promise<void>;
}

function normalizePath(path: string): string {
  if (!path.startsWith('/')) return `${WORKSPACE_ROOT}/${path}`;
  return path;
}

export const useWorkspace = create<WorkspaceState>((set, get) => ({
  ready: false,
  openFiles: [],
  activeFile: null,
  dirty: {},
  fileContents: {},
  loadingFiles: {},
  bottomTab: 'terminal',
  bottomPanelOpen: true,
  agentOpen: true,
  agentMessages: [
    {
      id: 'welcome',
      role: 'assistant',
      content:
        "Hey — I'm **Pi** (SuperGrok via [pi-supergrok](https://pi.dev/packages/pi-supergrok)). Ask me to create files, explain code, or refactor.\n\n1. `npm run dev` starts the Pi agent backend\n2. Settings → **Login SuperGrok** (or `npx pi` → `/login supergrok`)\n3. Offline mode still works without the server",
      ts: Date.now(),
    },
  ],
  agentBusy: false,
  previewHtml: null,
  previewPath: null,
  running: false,
  settingsOpen: false,
  fileTick: 0,
  terminalFocusToken: 0,

  init: async () => {
    await vfs.init();
    set({ ready: true, fileTick: get().fileTick + 1 });
  },

  openFile: (path) => {
    const normalized = normalizePath(path);
    const { openFiles, fileContents, dirty } = get();

    const alreadyOpen = openFiles.includes(normalized);
    const hasBuffer = fileContents[normalized] !== undefined;

    set({
      openFiles: alreadyOpen ? openFiles : [...openFiles, normalized],
      activeFile: normalized,
      // Keep existing buffer if we already have it; never seed empty for known files
      loadingFiles: hasBuffer
        ? get().loadingFiles
        : { ...get().loadingFiles, [normalized]: true },
    });

    // Only fetch when we don't have a buffer yet, or file is clean (refresh disk)
    if (!hasBuffer || !dirty[normalized]) {
      void vfs.read(normalized).then((content) => {
        const state = get();
        // Never clobber dirty local edits
        if (state.dirty[normalized]) {
          set({
            loadingFiles: { ...get().loadingFiles, [normalized]: false },
          });
          return;
        }
        // If content is null (missing), keep empty only for new files
        const text = content ?? '';
        set({
          fileContents: { ...get().fileContents, [normalized]: text },
          loadingFiles: { ...get().loadingFiles, [normalized]: false },
        });
      });
    }
  },

  closeFile: (path) => {
    const openFiles = get().openFiles.filter((f) => f !== path);
    const activeFile =
      get().activeFile === path ? (openFiles[openFiles.length - 1] ?? null) : get().activeFile;
    const dirty = { ...get().dirty };
    delete dirty[path];
    const fileContents = { ...get().fileContents };
    delete fileContents[path];
    const loadingFiles = { ...get().loadingFiles };
    delete loadingFiles[path];
    set({ openFiles, activeFile, dirty, fileContents, loadingFiles });
  },

  setActiveFile: (path) => set({ activeFile: path }),

  saveFile: async (path, content) => {
    const state = get();
    // Prefer explicit content; otherwise latest buffer; never fall back to '' if still loading
    const buffer = content ?? state.fileContents[path];
    if (buffer === undefined) {
      // Still loading or never opened — do not wipe the file
      console.warn('[purr] save skipped: no editor buffer for', path);
      return;
    }
    if (state.loadingFiles[path]) {
      console.warn('[purr] save skipped: file still loading', path);
      return;
    }
    await vfs.write(path, buffer);
    set({
      dirty: { ...get().dirty, [path]: false },
      fileContents: { ...get().fileContents, [path]: buffer },
      // Do NOT bump fileTick here — that reloads the editor and can race.
      // File tree can refresh without forcing content reload.
    });
    // Soft refresh tree only
    set({ fileTick: get().fileTick + 1 });
  },

  saveActiveFile: async () => {
    const { activeFile, fileContents, loadingFiles, dirty } = get();
    if (!activeFile) return;
    if (loadingFiles[activeFile]) return;
    const buffer = fileContents[activeFile];
    if (buffer === undefined) return;
    // Allow save even if not dirty (explicit user action)
    await vfs.write(activeFile, buffer);
    set({
      dirty: { ...get().dirty, [activeFile]: false },
      fileContents: { ...get().fileContents, [activeFile]: buffer },
      fileTick: get().fileTick + 1,
    });
    void dirty;
  },

  flushOpenFiles: async () => {
    const { openFiles, fileContents, dirty, loadingFiles } = get();
    const nextDirty = { ...dirty };
    let wrote = false;
    for (const path of openFiles) {
      if (loadingFiles[path]) continue;
      const buffer = fileContents[path];
      if (buffer === undefined) continue;
      // Only flush dirty buffers (or all open if dirty flag set)
      if (!dirty[path] && buffer === undefined) continue;
      if (!dirty[path]) continue;
      await vfs.write(path, buffer);
      nextDirty[path] = false;
      wrote = true;
    }
    for (const [path, isDirty] of Object.entries(dirty)) {
      if (!isDirty || openFiles.includes(path)) continue;
      if (loadingFiles[path]) continue;
      const buffer = fileContents[path];
      if (buffer === undefined) continue;
      await vfs.write(path, buffer);
      nextDirty[path] = false;
      wrote = true;
    }
    if (wrote) {
      set({ dirty: nextDirty, fileTick: get().fileTick + 1 });
    }
  },

  markDirty: (path, isDirty) => set({ dirty: { ...get().dirty, [path]: isDirty } }),

  setFileContent: (path, content) =>
    set({ fileContents: { ...get().fileContents, [path]: content } }),

  setBottomTab: (tab) => set({ bottomTab: tab, bottomPanelOpen: true }),

  setBottomPanelOpen: (open) => set({ bottomPanelOpen: open }),

  toggleBottomPanel: () => {
    const next = !get().bottomPanelOpen;
    set({ bottomPanelOpen: next });
    if (next && get().bottomTab === 'terminal') {
      set({ terminalFocusToken: get().terminalFocusToken + 1 });
    }
  },

  setAgentOpen: (open) => set({ agentOpen: open }),

  pushAgentMessage: (msg) => set({ agentMessages: [...get().agentMessages, msg] }),

  updateLastAssistant: (content) => {
    const msgs = [...get().agentMessages];
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i].role === 'assistant') {
        msgs[i] = { ...msgs[i], content };
        break;
      }
    }
    set({ agentMessages: msgs });
  },

  setAgentBusy: (busy) => set({ agentBusy: busy }),

  setPreview: (path, html) => {
    set({
      previewPath: path,
      previewHtml: html ?? null,
      bottomTab: 'preview',
      bottomPanelOpen: true,
    });
    if (path && html === undefined) {
      void vfs.read(path).then((c) => {
        if (c !== null) set({ previewHtml: c });
      });
    }
  },

  setRunning: (running) => set({ running }),

  setSettingsOpen: (open) => set({ settingsOpen: open }),

  refreshFiles: () => set({ fileTick: get().fileTick + 1 }),

  focusTerminal: () =>
    set({
      terminalFocusToken: get().terminalFocusToken + 1,
      bottomTab: 'terminal',
      bottomPanelOpen: true,
    }),

  reloadFromVfsIfClean: async (path) => {
    const state = get();
    if (state.dirty[path]) return;
    const content = await vfs.read(path);
    if (content === null) return;
    // Re-check dirty after await
    if (get().dirty[path]) return;
    set({
      fileContents: { ...get().fileContents, [path]: content },
    });
  },
}));
