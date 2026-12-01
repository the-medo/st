import { File, FileCode, FileText, Image, Shapes } from "lucide-react";
import type { Artifact } from "./model";

type Format = Pick<Artifact, "mime" | "editor">;

export function artifactType(item: Format) {
  if (item.editor?.type === "excalidraw") return { label: "Diagram", icon: Shapes };
  if (item.mime === "application/pdf") return { label: "PDF", icon: FileText };
  if (item.mime.startsWith("image/")) return { label: "Image", icon: Image };
  if (item.mime === "text/html") return { label: "Web page", icon: FileCode };
  if (item.mime.startsWith("text/")) return { label: "Document", icon: FileText };
  return { label: "File", icon: File };
}

export function ArtifactTypeIcon({ item, size = 16 }: { item: Format; size?: number }) {
  const { icon: Icon, label } = artifactType(item);
  return <Icon size={size} aria-hidden="true" data-artifact-type={label} />;
}
