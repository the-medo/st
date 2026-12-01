import { useEffect, useId, useRef, useState } from "react";
import { useLocation } from "react-router";
import { ChevronDown } from "lucide-react";
import type { HostArtifacts } from "../../../../integrations/ovis/app/src/lib/hostArtifacts";
import type { Artifact } from "../artifacts/model";
import { usePoll } from "../../lib/api";
import { ArtifactLink } from "../artifacts/ArtifactLink";
import { ArtifactIcon } from "../../components/ArtifactIcon";
import { ArtifactTypeIcon, artifactType } from "../artifacts/ArtifactTypeIcon";
import { ArtifactPanel } from "./ArtifactPanel";
import "./artifact-links.css";

export const agentsArtifacts: HostArtifacts = {
  projectLink: (project) => (
    <ArtifactLink
      className="medo-row-action st-project-artifacts"
      query={{ project: project.id }}
      aria-label={`Artifacts in ${project.name}`}
      title={`Artifacts in ${project.name}`}
    >
      <ArtifactIcon size={15} aria-hidden="true" />
    </ArtifactLink>
  ),
  conversationList: (threadId, open) => (
    <ConversationArtifacts key={threadId} threadId={threadId} onOpen={open} />
  ),
  panel: (props) => <ArtifactPanel key={`${props.threadId}:${props.artifactId}`} {...props} />,
};

function ConversationArtifacts({ threadId, onOpen }: { threadId: string; onOpen: (id: string) => void }) {
  const { pathname } = useLocation();
  const library = usePoll<{ artifacts: Artifact[] }>(
    "/api/artifacts",
    10000,
    pathname === "/agents" || pathname.startsWith("/agents/"),
  );
  const artifacts =
    library.data?.artifacts.filter((item) => item.source_chat === threadId) ?? [];
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => setOpen(false), [pathname]);
  if (!artifacts.length) return null;
  return (
    <div
      className="st-conversation-artifacts"
      ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="header-text-button st-conversation-artifacts-toggle"
        aria-label={`Artifacts from this conversation (${artifacts.length})`}
        aria-expanded={open}
        aria-controls={id}
        title="Artifacts from this conversation"
        onClick={() => setOpen((value) => !value)}
      >
        <ArtifactIcon size={16} aria-hidden="true" />
        <span className="st-conversation-artifacts-label">Artifacts</span>
        <span className="st-conversation-artifacts-count">{artifacts.length}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <nav
          id={id}
          className="st-conversation-artifacts-list"
          aria-label="Conversation artifacts"
        >
          <div className="st-conversation-artifacts-heading">
            Created in this conversation
          </div>
          {library.error && (
            <p role="status">
              Could not refresh artifacts. Showing the last loaded list.
            </p>
          )}
          <ul>
            {artifacts.map((item) => (
              <li key={item.id}>
                <ArtifactLink
                  query={{ id: item.id }}
                  onClick={(event) => {
                    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                    event.preventDefault();
                    setOpen(false);
                    trigger.current?.focus();
                    onOpen(item.id);
                  }}
                  title={`${item.title} · ${artifactType(item).label}`}
                >
                  <ArtifactTypeIcon item={item} />
                  <span className="st-artifact-list-title">{item.title}<small>{artifactType(item).label}</small></span>
                </ArtifactLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
    </div>
  );
}
