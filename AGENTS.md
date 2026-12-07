# Working on S.T.
  
  Read the relevant component instructions before making changes. Run its documented commands from the component directory.
  
  - [STapp](stapp/AGENTS.md) covers the assistant, planner, voice and panel.
  - [SM Manager](sm-manager/AGENTS.md) covers the monitor and its independent deployment.
  
  Agent skills live in `.agents/skills/` in the open Agent Skills format. After adding or renaming one on `main`, run `python3 scripts/install-agent-skills.py` from the primary checkout to link it for Claude Code, Codex and Antigravity.

  Keep household notes, local configuration, credentials and live databases outside version control.
  