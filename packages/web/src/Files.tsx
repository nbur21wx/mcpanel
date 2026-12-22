import { useEffect, useState } from "react";
import type { FileEntry } from "./api";
import { IconFile, IconFolder, IconSave, IconTrash } from "./Icons";
import { Alert, Empty, useConfirm, ViewHeader } from "./ui";

export function Files({
  entries,
  cwd,
  loading,
  error,
  onNavigate,
  onRead,
  onSave,
  onDelete,
  onDirtyChange,
}: {
  entries: FileEntry[];
  cwd: string;
  loading: boolean;
  error: string | null;
  onNavigate: (path: string) => void;
  onRead: (path: string) => Promise<string>;
  onSave: (path: string, content: string) => Promise<unknown>;
  onDelete: (path: string) => Promise<unknown>;
  /** Lets the parent guard navigation that would throw away edits. */
  onDirtyChange: (dirty: boolean) => void;
}) {
  const confirm = useConfirm();
  /** A failed open or delete; listing errors arrive through `error`. */
  const [actionError, setActionError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    path: string;
    content: string;
    original: string;
  } | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const dirty = editing !== null && editing.content !== editing.original;

  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  // The browser asks before a refresh or tab close throws the edits away.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const report = (err: unknown) => setActionError(err instanceof Error ? err.message : String(err));

  const save = async () => {
    if (!editing) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(editing.path, editing.content);
      setEditing({ ...editing, original: editing.content });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  // Ctrl/Cmd-S saves, matching every editor.
  useEffect(() => {
    if (!editing) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const joinPath = (name: string) => (cwd ? `${cwd}/${name}` : name);
  const parent = cwd.includes("/") ? cwd.slice(0, cwd.lastIndexOf("/")) : "";

  if (editing) {
    return (
      <div className="view editor">
        <ViewHeader
          title={editing.path}
          description={
            dirty ? <span className="dirty">Unsaved changes</span> : "Ctrl+S to save"
          }
        >
          <button
            className="btn"
            onClick={async () => {
              const ok =
                !dirty ||
                (await confirm({
                  title: "Discard changes",
                  message: `Close ${editing.path} without saving?`,
                  action: "Discard",
                }));
              if (ok) setEditing(null);
            }}
          >
            Close
          </button>
          <button className="btn btn-primary" onClick={() => void save()} disabled={saving}>
            <IconSave size={14} /> {saving ? "Saving…" : "Save"}
          </button>
        </ViewHeader>
        {saveError && <Alert>{saveError}</Alert>}
        <textarea
          aria-label={`contents of ${editing.path}`}
          spellCheck={false}
          value={editing.content}
          onChange={(e) => setEditing({ ...editing, content: e.target.value })}
        />
      </div>
    );
  }

  return (
    <div className="view files">
      <ViewHeader
        title="Files"
        description={
          <nav className="crumb" aria-label="path">
            <button onClick={() => onNavigate("")} disabled={!cwd}>
              root
            </button>
            {cwd && <span>/ {cwd}</span>}
          </nav>
        }
      >
        {cwd && (
          <button className="btn" onClick={() => onNavigate(parent)}>
            Up one level
          </button>
        )}
      </ViewHeader>

      {error && <Alert>{error}</Alert>}
      {actionError && <Alert>{actionError}</Alert>}

      {loading ? (
        <Empty title="Loading…" />
      ) : entries.length === 0 ? (
        <Empty icon={<IconFolder size={20} />} title="This folder is empty" />
      ) : (
        <ul className="list">
          {entries.map((entry) => {
            const path = joinPath(entry.name);
            return (
              <li key={entry.name}>
                <button
                  className="item-link"
                  onClick={() => {
                    setActionError(null);
                    if (entry.isDir) onNavigate(path);
                    else
                      void onRead(path).then(
                        (content) => setEditing({ path, content, original: content }),
                        report,
                      );
                  }}
                >
                  {entry.isDir ? <IconFolder /> : <IconFile />}
                  <span className="item-title">{entry.name}</span>
                </button>
                <span className="item-meta">{entry.isDir ? "" : formatSize(entry.size)}</span>
                <button
                  className="btn btn-ghost btn-ghost-danger btn-icon"
                  title="delete"
                  aria-label={`delete ${entry.name}`}
                  onClick={async () => {
                    const ok = await confirm({
                      title: entry.isDir ? "Delete folder" : "Delete file",
                      message: `Delete ${entry.name}${entry.isDir ? " and everything inside it" : ""}? This cannot be undone.`,
                      action: "Delete",
                    });
                    if (!ok) return;
                    setActionError(null);
                    void onDelete(path).catch(report);
                  }}
                >
                  <IconTrash size={14} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
