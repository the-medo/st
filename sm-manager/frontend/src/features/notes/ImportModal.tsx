import { useRef, useState } from "react";
import { FileUp, X } from "lucide-react";
import { importEnexFiles } from "./api";
import type { ImportSummary } from "./types";

export function ImportModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [notebook, setNotebook] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<ImportSummary | null>(null);

  const submit = async () => {
    if (!files.length || busy) return;
    setBusy(true);
    setError("");
    try {
      const summary = await importEnexFiles(files, notebook);
      setResult(summary);
      onImported();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="notes-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="notes-import-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="notes-modal">
        <div className="notes-modal-header">
          <h2 id="notes-import-title">Import Evernote (.enex)</h2>
          <button
            type="button"
            className="notes-icon-btn"
            aria-label="Close"
            disabled={busy}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="notes-modal-body">
          <p className="notes-modal-hint">
            Select one or more <code>.enex</code> export files. Each file creates
            or reuses a notebook named after the file unless overridden below.
            Attachments are saved to your NAS; re-importing skips duplicate notes.
          </p>

          <label className="notes-field">
            <span>ENEX files</span>
            <input
              ref={inputRef}
              type="file"
              accept=".enex,.ENEX,application/xml,text/xml"
              multiple
              disabled={busy}
              onChange={(e) =>
                setFiles(Array.from(e.target.files ?? []))
              }
            />
          </label>

          {files.length > 0 && (
            <ul className="notes-import-files">
              {files.map((f) => (
                <li key={`${f.name}-${f.size}`}>
                  <span>{f.name}</span>
                  <small>{(f.size / (1024 * 1024)).toFixed(1)} MB</small>
                </li>
              ))}
            </ul>
          )}

          <label className="notes-field">
            <span>Target notebook override (optional)</span>
            <input
              type="text"
              placeholder="Leave empty to use each .enex filename"
              value={notebook}
              disabled={busy}
              onChange={(e) => setNotebook(e.target.value)}
            />
          </label>

          {error && <div className="notes-alert notes-alert-error">{error}</div>}

          {result && (
            <div className="notes-alert notes-alert-ok">
              <strong>Import complete:</strong> {result.notes_imported} imported,{" "}
              {result.notes_skipped} skipped, {result.attachments_imported}{" "}
              attachments ({(result.bytes_written / (1024 * 1024)).toFixed(1)} MB).
              {result.errors.length > 0 && (
                <div className="notes-import-errors">
                  {result.errors.slice(0, 5).map((e, i) => (
                    <div key={i}>{e}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="notes-modal-footer">
          <button
            type="button"
            className="notes-btn"
            disabled={busy}
            onClick={onClose}
          >
            {result ? "Done" : "Cancel"}
          </button>
          <button
            type="button"
            className="notes-btn notes-btn-primary"
            disabled={!files.length || busy}
            onClick={submit}
          >
            <FileUp size={15} />
            <span>{busy ? "Importing…" : "Import"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
