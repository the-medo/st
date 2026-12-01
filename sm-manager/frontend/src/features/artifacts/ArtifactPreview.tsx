import { ArtifactTypeIcon, artifactType } from "./ArtifactTypeIcon";
import { fileUrl, type Artifact } from "./model";

/** Keep library and conversation previews under the same iframe sandbox. */
export function ArtifactPreview({ item, large = false }: { item: Artifact; large?: boolean }) {
  const url = item.preview_base
    ? item.preview_base + item.entrypoint.split("/").map(encodeURIComponent).join("/")
    : fileUrl(item.id, item.revision, item.entrypoint);
  if (item.mime === "text/html")
    return (
      <div className={large ? "artifact-page" : "artifact-thumbnail"}>
        <iframe
          src={url}
          title={`${item.title} preview`}
          loading="lazy"
          sandbox={large ? "allow-scripts" : ""}
          tabIndex={large ? 0 : -1}
        />
      </div>
    );
  if (item.mime.startsWith("image/"))
    return <img className="artifact-image" src={url} alt={item.title} loading="lazy" />;
  if (item.mime === "application/pdf" && large)
    return <iframe className="artifact-page" src={url} title={`${item.title} PDF`} />;
  return (
    <div className="artifact-file-preview">
      <ArtifactTypeIcon item={item} size={large ? 72 : 48} />
      <span>{artifactType(item).label}</span>
    </div>
  );
}
