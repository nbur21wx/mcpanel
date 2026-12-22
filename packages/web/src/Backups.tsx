import type { BackupEntry } from "./api";
import { IconArchive, IconTrash } from "./Icons";
import { Alert, Empty, useConfirm, ViewHeader } from "./ui";

export function Backups({
  backups,
  busy,
  loading,
  error,
  running,
  onCreate,
  onRestore,
  onDelete,
}: {
  backups: BackupEntry[];
  busy: "create" | "restore" | "delete" | null;
  loading: boolean;
  error: string | null;
  /** A running server cannot be restored over. */
  running: boolean;
  onCreate: () => void;
  onRestore: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const confirm = useConfirm();

  return (
    <div className="view backups">
      <ViewHeader
        title="Backups"
        description={
          loading
            ? "Loading…"
            : `${backups.length} ${backups.length === 1 ? "archive" : "archives"}${
                running && backups.length > 0 ? " · stop the server to restore" : ""
              }`
        }
      >
        <button className="btn btn-primary" onClick={onCreate} disabled={busy !== null}>
          <IconArchive size={14} /> {busy === "create" ? "Backing up…" : "Back up now"}
        </button>
      </ViewHeader>
      {error && <Alert>{error}</Alert>}
      {(busy === "restore" || busy === "delete") && (
        <p className="hint" role="status">
          {busy === "restore" ? "Restoring backup…" : "Deleting backup…"}
        </p>
      )}
      {loading ? (
        <Empty title="Loading…" />
      ) : backups.length === 0 ? (
        <Empty icon={<IconArchive size={20} />} title="No backups yet">
          Back up before changing mods or world settings.
        </Empty>
      ) : (
        <ul className="list">
          {backups.map((backup) => {
            // People look backups up by when they were made, not by id.
            const date = formatDate(backup.createdAt);
            const name = date ? `the backup from ${date}` : backup.id;
            return (
            <li key={backup.id}>
              <IconArchive />
              <span className="item-main">
                <span className={date ? "item-title" : "item-title mono"} title={backup.id}>
                  {date || backup.id}
                </span>
                <span className="item-sub">{formatSize(backup.sizeBytes)}</span>
              </span>
              <button
                className="btn btn-sm"
                disabled={busy !== null || running}
                title={running ? "Stop the server to restore" : undefined}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Restore backup",
                    message: `Restore ${name}? Current files will be overwritten.`,
                    action: "Restore",
                  });
                  if (ok) onRestore(backup.id);
                }}
              >
                Restore
              </button>
              <button
                className="btn btn-ghost btn-ghost-danger btn-icon"
                title="delete backup"
                aria-label={`delete ${name}`}
                disabled={busy !== null}
                onClick={async () => {
                  const ok = await confirm({
                    title: "Delete backup",
                    message: `Delete ${name}? This cannot be undone.`,
                    action: "Delete",
                  });
                  if (ok) onDelete(backup.id);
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

function formatDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
