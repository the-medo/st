import type { ReactNode } from 'react';
import type { MedoProject } from '../../shared/medo.ts';

/** Host-owned library links; standalone Ovis does not need an artifact service. */
export interface HostArtifacts {
  projectLink: (project: MedoProject) => ReactNode;
  conversationList: (threadId: string, open: (artifactId: string) => void) => ReactNode;
  panel: (props: HostArtifactPanelProps) => ReactNode;
}

export interface HostArtifactPanelProps {
  artifactId: string;
  threadId: string;
  docked: boolean;
  panelStart?: ReactNode;
  onClose: () => void;
}
