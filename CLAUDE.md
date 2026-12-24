# icm-agent-memory

Follow `ICM_RULES.md`. It is the single source of truth. `AGENTS.md` and `SKILL.md` point to it.

## Rules

- At session start: `icm session`
- After each ICM stage: `icm remember "lesson text" <stage>`
- After finishing a task: `icm clean`
- Check setup with `icm doctor`
- Build or refresh the code graph with `icm graph update .` and open `graphify-out/graph.html` to explore it
- Query the graph with `icm graph query`, `path`, `explain`, `affected`, or `god-nodes`
- Never delete `icm/`, `graphify-out/memory/LESSONS.md`, or `graphify-out/graph.json`.
- Do not edit shell profiles or global config.
- No network or API keys are needed. The graph engine is built into the binary.

## Skill

Run `icm connect claude` to copy `SKILL.md` to `~/.claude/skills/icm-guide/SKILL.md`. When the skill is installed and your setup supports slash commands, `/icm-guide` starts the workflow.

Full guardrails are in `AGENTS.md`. Details are in `SKILL.md` and `HARNESSES.md`.
