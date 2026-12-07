#!/usr/bin/env python3
"""Link this repository's agent skills into every agent's user skill folder.

Skills live once, in `.agents/skills/<name>/SKILL.md` (the open Agent Skills
format). Agents look for user-wide skills in different folders:

  ~/.agents/skills   cross-agent folder (Antigravity CLI, Codex and others)
  ~/.claude/skills   Claude Code
  ~/.codex/skills    Codex

Each link points at the primary checkout, so `git pull` updates every agent.
Existing folders and links you made yourself are left alone unless --replace
is given; links into another checkout of this repository are updated.

  scripts/install-agent-skills.py                 # all skills
  scripts/install-agent-skills.py st-devices      # selected skills
  scripts/install-agent-skills.py --check         # report only
"""
import argparse
import subprocess
import sys
from pathlib import Path

TARGETS = ["~/.agents/skills", "~/.claude/skills", "~/.codex/skills"]


def primary_checkout(start: Path) -> Path:
    listing = subprocess.run(
        ["git", "-C", str(start), "worktree", "list", "--porcelain"],
        check=True, capture_output=True, text=True,
    ).stdout
    first = next(line for line in listing.splitlines() if line.startswith("worktree "))
    return Path(first.removeprefix("worktree ")).resolve()


def checkouts(start: Path) -> list[Path]:
    listing = subprocess.run(
        ["git", "-C", str(start), "worktree", "list", "--porcelain"],
        check=True, capture_output=True, text=True,
    ).stdout
    return [Path(l.removeprefix("worktree ")).resolve() for l in listing.splitlines() if l.startswith("worktree ")]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("skills", nargs="*", help="Skill names (default: all)")
    parser.add_argument("--source", type=Path, help="Checkout to link to (default: the primary checkout)")
    parser.add_argument("--check", action="store_true", help="Report without changing anything")
    parser.add_argument("--replace", action="store_true", help="Also replace other links and copies (copies are renamed *.bak)")
    args = parser.parse_args()

    here = Path(__file__).resolve().parent
    source = (args.source or primary_checkout(here)).resolve()
    ours = checkouts(here)
    available = {p.parent.name: p.parent for p in sorted((source / ".agents/skills").glob("*/SKILL.md"))}
    if not available:
        print(f"No skills found in {source / '.agents/skills'}", file=sys.stderr)
        return 1
    unknown = [s for s in args.skills if s not in available]
    if unknown:
        print(f"Unknown skills: {', '.join(unknown)}. Available: {', '.join(available)}", file=sys.stderr)
        return 1
    wanted = {name: available[name] for name in (args.skills or available)}

    problems = 0
    for folder in TARGETS:
        root = Path(folder).expanduser()
        for name, skill in wanted.items():
            link = root / name
            state = "missing"
            if link.is_symlink():
                target = Path(link.readlink() if link.readlink().is_absolute() else link.parent / link.readlink()).resolve(strict=False)
                if target == skill:
                    print(f"ok       {link}")
                    continue
                state = "ours" if any(target.is_relative_to(c) for c in ours) else "foreign-link"
            elif link.exists():
                state = "copy"
            if args.check:
                print(f"{state:<8} {link}")
                problems += 1
                continue
            if state in {"foreign-link", "copy"} and not args.replace:
                print(f"skipped  {link} ({'a link elsewhere' if state == 'foreign-link' else 'an existing folder'}; use --replace)")
                problems += 1
                continue
            root.mkdir(parents=True, exist_ok=True)
            if state == "copy":
                backup = link.with_name(link.name + ".bak")
                if backup.exists():
                    print(f"skipped  {link} ({backup.name} already exists)")
                    problems += 1
                    continue
                link.rename(backup)
            elif state in {"ours", "foreign-link"}:
                link.unlink()
            link.symlink_to(skill, target_is_directory=True)
            print(f"linked   {link} -> {skill}")
    return 1 if args.check and problems else 0


if __name__ == "__main__":
    sys.exit(main())
