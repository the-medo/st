import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { Download, ExternalLink, RefreshCw, X } from "lucide-react";
import type { HostArtifactPanelProps } from "../../../../integrations/ovis/app/src/lib/hostArtifacts";
import { MedoDialog } from "../../../../integrations/ovis/app/src/components/MedoProjects";
import { ArtifactIcon } from "../../components/ArtifactIcon";
import { usePoll } from "../../lib/api";
import { ArtifactLink } from "../artifacts/ArtifactLink";
import { ArtifactPreview } from "../artifacts/ArtifactPreview";
import { artifactType } from "../artifacts/ArtifactTypeIcon";
import { fileUrl, type ArtifactDetail } from "../artifacts/model";
import "./artifact-panel.css";

export function ArtifactPanel({ artifactId, threadId, docked, panelStart, onClose }: HostArtifactPanelProps) {
  const { pathname } = useLocation();
  const active = pathname === "/agents" || pathname.startsWith("/agents/");
  const artifact = usePoll<ArtifactDetail>(`/api/artifacts/${encodeURIComponent(artifactId)}`, 10000, active);
  const surface = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!docked || !active) return;
    const opener = document.activeElement;
    const panel = surface.current;
    panel?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected &&
          (panel?.contains(document.activeElement) || document.activeElement === document.body)) opener.focus();
    };
  }, [docked, active]);
  const detail = artifact.data?.source_chat === threadId ? artifact.data : null;
  const entry = detail?.manifest.files.find((file) => file.path === detail.manifest.entrypoint);
  const preview = detail && entry && {
    ...detail,
    entrypoint: detail.manifest.entrypoint,
    revision: detail.selected_revision,
    mime: entry.mime,
  };
  const title = detail?.title ?? "Artifact";
  const content = (
    <div
      className="st-artifact-panel-content"
      ref={surface}
      tabIndex={-1}
      onKeyDown={(event) => {
        if (docked && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      {docked && (
        <header className="st-artifact-panel-heading">
          <ArtifactIcon size={20} aria-hidden="true" />
          <h2 title={title}>{title}</h2>
          <button type="button" className="icon-button" aria-label="Close artifact" title="Close artifact" onClick={onClose}><X size={18} /></button>
        </header>
      )}
      <div className="st-artifact-panel-toolbar">
        {preview && <span>{artifactType(preview).label} · Revision {preview.revision}</span>}
        <div className="st-artifact-panel-actions">
          <button type="button" className="icon-button" aria-label="Refresh artifact" title="Refresh artifact" onClick={artifact.refresh}><RefreshCw size={16} /></button>
          {preview && <a className="icon-button" href={`${fileUrl(preview.id, preview.revision, preview.entrypoint)}?download=1`} download aria-label="Download artifact" title="Download artifact"><Download size={16} /></a>}
          <ArtifactLink className="st-artifact-library-link" query={{ id: artifactId }}><ExternalLink size={15} aria-hidden="true" />Open in library</ArtifactLink>
        </div>
      </div>
      {artifact.error && <div className="st-artifact-panel-notice" role="alert">{artifact.error}{detail && " · Showing the last loaded revision."}<button type="button" onClick={artifact.refresh}>Retry</button></div>}
      {!artifact.data && !artifact.error && <p className="st-artifact-panel-notice" role="status">Loading artifact…</p>}
      {artifact.data && !preview && <p className="st-artifact-panel-notice" role="alert">This artifact is no longer available in this conversation.</p>}
      {preview && <div className="st-artifact-panel-preview"><ArtifactPreview key={`${preview.id}:${preview.revision}`} item={preview} large /></div>}
    </div>
  );
  return docked ? (
    <aside className="st-artifact-panel" aria-label="Artifact preview">
      {panelStart}{content}
    </aside>
  ) : (
    <MedoDialog title={title} onClose={onClose} wide className="st-artifact-dialog">
      {content}
    </MedoDialog>
  );
}
