import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronDown, FolderOpen } from 'lucide-react';
import type { MedoProject, MedoStyle } from '../../shared/medo.ts';
import { usePhoneSheetBack } from '../lib/sheetHistory.ts';
import { ProjectIcon, projectColors } from './MedoProjects.tsx';
import './MedoProjectPicker.css';

/** The sidebar's colours, plus the edge an option draws: the border, else the title colour (as S.T.'s Artifacts picker). */
function pickerColors(style: MedoStyle): CSSProperties {
  return { ...projectColors(style), '--medo-pick-edge': style.borderColor || style.titleColor || 'var(--border)' } as CSSProperties;
}

/** `other`: the words for a folder outside the projects; the option offers it with an ellipsis, the title names it plainly. */
function ProjectBadge({ project, other }: { project: MedoProject | undefined; other: string }) {
  return <span className="medo-pick-badge">
    {project ? <ProjectIcon style={project.appearance ?? {}} /> : <span className="medo-project-icon" aria-hidden="true"><FolderOpen size={16} /></span>}
    <span>{project?.name ?? other}</span>
  </span>;
}

/**
 * The project a new conversation starts in, drawn as the sidebar draws it (icon, title and section
 * colours), after the select-only combobox of the WAI-ARIA practices. `''` is a folder outside the
 * projects. Shares its look with the Artifacts project filter in S.T.'s console.
 */
export function MedoProjectPicker({ projects, value, onChange, disabled = false }: {
  projects: MedoProject[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const options = [...projects.map((project) => ({ id: project.id, project })), { id: '', project: undefined }];
  const [active, setActive] = useState(0);
  const selected = projects.find((project) => project.id === value);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  usePhoneSheetBack(() => setOpen(false), open);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  useEffect(() => {
    if (open) root.current?.querySelectorAll<HTMLButtonElement>('[role="option"]')[active]?.focus();
  }, [open, active]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  const show = () => { setActive(Math.max(0, options.findIndex((option) => option.id === value))); setOpen(true); };
  return <span className="medo-pick" ref={root} style={pickerColors(selected?.appearance ?? {})}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={(event) => {
      if (!open) return;
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      setActive((current) => event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
    }}>
    <button ref={trigger} type="button" className="medo-pick-trigger" role="combobox" aria-label="Project" aria-expanded={open}
      aria-haspopup="listbox" aria-controls={id} data-value={value} disabled={disabled}
      onClick={() => { if (open) setOpen(false); else show(); }}
      onKeyDown={(event) => { if (!open && ['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); show(); } }}>
      <ProjectBadge project={selected} other="Other folder" />
      <ChevronDown size={16} aria-hidden="true" />
    </button>
    {open && <span id={id} role="listbox" aria-label="Projects" className="medo-pick-options">
      {options.map((option, index) => <button type="button" key={option.id} role="option" aria-selected={option.id === value}
        tabIndex={active === index ? 0 : -1} style={pickerColors(option.project?.appearance ?? {})}
        onClick={() => { onChange(option.id); close(); }}>
        <ProjectBadge project={option.project} other="Other folder…" />
        {option.id === value && <Check size={15} aria-hidden="true" />}
      </button>)}
    </span>}
  </span>;
}
