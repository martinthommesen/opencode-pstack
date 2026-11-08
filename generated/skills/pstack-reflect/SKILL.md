---
name: pstack-reflect
description: "Spawn three parallel review subagents over the active transcript, surface learnings, and route each to a concrete edit on an existing skill. Use when the user says reflect."
disable-model-invocation: true
---

# Reflect

Mine the current conversation for durable learnings, then route them into skill edits.

Invoke when the user says "reflect" or "/reflect". Skip when the conversation is trivial, off-topic, or already covered by an existing skill the parent followed correctly. One-offs are not learnings.

## 1. Locate the active transcript

Before fanning out, export this session into a scratch file outside the repo:

```bash
opencode session export "$OPENCODE_SESSION_ID" > <scratch-file>
```

Stay within this session. Don't read other projects' sessions or OpenCode's database. If the export fails, pass a tight digest of the session instead.

## 2. Spawn three reviewers in parallel

One message, three `subagent` calls, `agent: "general"`, `background: true`. Reviewers need MCP access to look up the tickets, chat threads, and observability traces the transcript references.

Each reviewer and the synthesizer name a role. Set `model` to its value. If the `subagent` tool rejects a model, omit `model` and say so. Pick each subagent's reasoning level for the job, per the Subagents section of the **pstack-poteto-mode** skill.

| Lens | Role | `model` | Prompt template |
|---|---|---|---|
| Judgment | `reflect judgment, divergent, synthesizer` | {{role:reflect judgment, divergent, synthesizer}} | `references/judgment-reviewer.md` |
| Tooling | `reflect tooling` | {{role:reflect tooling}} | `references/tooling-reviewer.md` |
| Divergent | `reflect judgment, divergent, synthesizer` | {{role:reflect judgment, divergent, synthesizer}} | `references/divergent-reviewer.md` |

Pass each template verbatim, substituting the transcript path or digest where marked. Reviewers return findings in the `subagent` response body.

## 3. Synthesize

One `subagent` call, `agent: "general"`, with the `reflect judgment, divergent, synthesizer` role ({{role:reflect judgment, divergent, synthesizer}}). It spot-verifies citations through MCP. Pass `references/synthesizer.md` verbatim, with each reviewer's full output inlined where marked. It returns an Accepted / Rejected / Backlog list.

## 4. Structural enforcement check

Move any Accepted item that a lint rule, script, metadata flag, or runtime check would enforce more reliably to Backlog. See the **pstack-principle-encode-lessons-in-structure** skill.

## 5. Apply

Present the synthesizer's full Accepted / Rejected / Backlog output and wait for explicit approval before applying any Accepted edit. The user picks the subset and may redirect routings. Skill changes affect every future agent in the org. Do not auto-apply.

File each Backlog item to your team's devex or backlog tracker without waiting. Only the Accepted list waits for approval.

Never edit a skill inside the installed plugin. Before approval, show its destination, `.opencode/skills/<skill>/` or `~/.config/opencode/skills/<skill>/`. After approval, copy the skill folder there and edit the copy. A skill on disk replaces a plugin skill with the same ID. Never open a PR or push.

Follow each approved row's Routing exactly:

- Trivial existing-skill edit (a one-line bullet, a tightened sentence, a stale fact corrected): the parent does it directly.
- Substantive existing-skill edit (a new section, a new pattern table, more than ~10 lines): follow `playbooks/authoring-a-skill.md` in the **pstack-poteto-mode** skill.
- `tune description: <skill path>` (the skill exists but didn't trigger when it should have): rewrite its description, then check that it triggers when it should.
- `new skill: <kebab-name>`: create it per the same playbook. Do not invent the shape ad hoc.

If your environment ships a SKILL.md validator, run it on every touched skill before declaring done.

## 6. Summarize for the user

Short list, no preamble:

- Edits applied: `<skill path>`. What changed, one line each.
- New skills created: `<skill path>`. One line each (rare).
- Backlog filed to the devex tracker: `<issue title>` (`<tags>`). One line each.
- Dropped: one line per rejected finding + reason from the synthesizer.
