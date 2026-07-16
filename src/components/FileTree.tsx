import { useEffect, useState } from 'react';
import { vfs, WORKSPACE_ROOT } from '../lib/vfs';
import { useWorkspace } from '../store/workspace';

type Entry = { name: string; type: 'file' | 'dir'; path: string };

function fileIcon(name: string): string {
  if (name.endsWith('.ts') || name.endsWith('.tsx')) return 'TS';
  if (name.endsWith('.js') || name.endsWith('.jsx')) return 'JS';
  if (name.endsWith('.json')) return '{}';
  if (name.endsWith('.md')) return 'MD';
  if (name.endsWith('.html')) return '<>';
  if (name.endsWith('.css')) return '#';
  if (name.endsWith('.svg')) return '◈';
  return '·';
}

function extBadge(name: string): string {
  const i = name.lastIndexOf('.');
  if (i < 0) return '';
  return name.slice(i + 1).toUpperCase().slice(0, 4);
}

export function FileTree() {
  const openFile = useWorkspace((s) => s.openFile);
  const activeFile = useWorkspace((s) => s.activeFile);
  const fileTick = useWorkspace((s) => s.fileTick);
  const refreshFiles = useWorkspace((s) => s.refreshFiles);

  const [entries, setEntries] = useState<Entry[]>([]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  useEffect(() => {
    return vfs.subscribe(() => refreshFiles());
  }, [refreshFiles]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const files = await vfs.listFiles(WORKSPACE_ROOT);
      const dirs = new Set<string>();
      const result: Entry[] = [];

      for (const f of files) {
        // hide git internals (still on disk for isomorphic-git)
        if (f.includes('/.git/') || f.endsWith('/.git')) continue;
        if (f.endsWith('/.purr-packages.json') || f.includes('/.purr-packages.json')) continue;
        const rel = f.startsWith(WORKSPACE_ROOT + '/')
          ? f.slice(WORKSPACE_ROOT.length + 1)
          : f.replace(/^\//, '');
        const parts = rel.split('/').filter(Boolean);
        let acc = WORKSPACE_ROOT;
        for (let i = 0; i < parts.length - 1; i++) {
          acc += '/' + parts[i];
          if (!dirs.has(acc)) {
            dirs.add(acc);
            result.push({ name: parts[i], type: 'dir', path: acc });
          }
        }
        result.push({ name: parts[parts.length - 1], type: 'file', path: f });
      }

      result.sort((a, b) => a.path.localeCompare(b.path));
      if (!cancelled) setEntries(result);
    })();
    return () => {
      cancelled = true;
    };
  }, [fileTick]);

  const visible = entries.filter((e) => {
    const parts = e.path.replace(WORKSPACE_ROOT, '').split('/').filter(Boolean);
    let acc = WORKSPACE_ROOT;
    for (let i = 0; i < parts.length - 1; i++) {
      acc += '/' + parts[i];
      if (collapsed[acc]) return false;
    }
    return true;
  });

  const depth = (path: string) =>
    path.replace(WORKSPACE_ROOT, '').split('/').filter(Boolean).length - 1;

  const addFile = async () => {
    const name = window.prompt('New file path (relative to workspace, e.g. src/app.ts):');
    if (!name) return;
    const path = name.startsWith('/') ? name : `${WORKSPACE_ROOT}/${name}`;
    await vfs.write(path, '');
    openFile(path);
    refreshFiles();
  };

  const addFolder = async () => {
    const name = window.prompt('New folder path (relative to workspace):');
    if (!name) return;
    const path = name.startsWith('/') ? name : `${WORKSPACE_ROOT}/${name}`;
    await vfs.mkdir(path);
    refreshFiles();
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-header">
        <span>Files</span>
        <div className="sidebar-header-actions">
          <button className="btn-icon" title="New file" onClick={() => void addFile()} type="button">
            +
          </button>
          <button className="btn-icon" title="New folder" onClick={() => void addFolder()} type="button">
            ⌂
          </button>
        </div>
      </div>
      <div className="file-tree">
        {visible.map((e) => {
          if (e.type === 'dir') {
            const isCollapsed = !!collapsed[e.path];
            return (
              <div
                key={e.path}
                className="tree-item dir"
                style={{ paddingLeft: 8 + depth(e.path) * 12 }}
                onClick={() => setCollapsed((c) => ({ ...c, [e.path]: !c[e.path] }))}
              >
                <span className="icon">{isCollapsed ? '▸' : '▾'}</span>
                <span>{e.name}</span>
              </div>
            );
          }
          return (
            <div
              key={e.path}
              className={`tree-item ${activeFile === e.path ? 'active' : ''}`}
              style={{ paddingLeft: 8 + depth(e.path) * 12 }}
              onClick={() => openFile(e.path)}
            >
              <span className="icon" style={{ color: 'var(--accent)', fontSize: 9, fontWeight: 700 }}>
                {fileIcon(e.name)}
              </span>
              <span>{e.name}</span>
              <span className="badge">{extBadge(e.name)}</span>
            </div>
          );
        })}
      </div>
    </aside>
  );
}
