---
name: pstack-setup-pstack
description: "Configure which models pstack uses per role and at what reasoning budget, and the OpenCode settings pstack relies on. Detects your available models and writes them to the plugin's options. Use for /setup-pstack, \"configure pstack models\", \"pstack budget\", or changing pstack's model choices."
---

# Setup pstack

Write pstack's model roles to the plugin's `options` in OpenCode's global config, and propose the two experimental settings pstack relies on. Change nothing until the user approves the exact diff.

Global config is `~/.config/opencode/opencode.jsonc` or `~/.config/opencode/opencode.json`, whichever exists. Keep every unrelated setting, comment, and `$schema` line as it is. Saving the file reloads OpenCode's config and the plugin, so no restart is needed.

## Steps

### 1. Detect available models

List the models with `tools.opencode.models` in `execute` (pass `limit: 100` and read every page), or with `opencode models` in the shell. Each is `provider/model`, and each lists its variants, which are its reasoning levels. Write a real model as `provider/model#variant`. If you cannot detect any, ask the user to paste what they have. Never write a model you have not confirmed is available. The value `session` is always valid and means the role runs on the session's model.

### 2. Load current state

Find the plugin's entry in `plugins`. It is a package spec such as `"opencode-pstack"` (with or without a version), a git spec, a local path, or an object with `package` and `options`. If the entry is an object, treat `options.budget` and `options.roles` as the current choices. A key in `options.roles` that isn't a role in step 5 is from a retired role. Drop it and say so. If the plugin isn't in global config, say so and ask whether to add it there.

### 3. Budget, map, and confirm

**(a) Ask for a budget** with the `question` tool, using these exact labels, and name the current budget if there is one:

- `unlimited: max reasoning`
- `large: xhigh reasoning`
- `medium: high reasoning`
- `small: medium reasoning`

**(b) Propose a table.** pstack's own split puts code delegates on a fast, strong code model, and the hardest changes, prose, and judgment on the strongest judgment model. The review panels use one of each, so they stay diverse. Choose the two from what step 1 found, and prefer Grok for code and Claude Opus for judgment when they are available. A model the user reaches through several providers is one choice: ask which provider they want, because providers bill differently. If only one strong model is available, use it everywhere and say that panels won't be diverse.

On a rerun, keep any role the user set to something else.

**(c) Apply the budget.** `unlimited`, `large`, `medium`, and `small` target the variants `max`, `xhigh`, `high`, and `medium`. Set each real model's variant to the target. If the model has no such variant, use its highest variant at or below the target on the ladder `max` > `xhigh` > `high` > `medium` > `low`, and otherwise its nearest one. A model with no variants gets no `#variant`. `session` doesn't change.

**(d) Show the roles and confirm.** Show every role with its model, and every retired role you dropped. Ask whether to accept as is or change specific roles, offering the detected models and `session`. Use the `question` tool. Panel roles (`arena runners`, `architect runners`, `interrogate reviewers`) take a list, and one subagent runs per entry, so the list length sets the count. `arena cross-judge pool` is also a list, but Arena runs one judge. It uses the first value that isn't the session's own model, so order it by preference. A model from another vendor gives the most independent check. `session` never judges. `swarm workers` is the default model for every worker unless a race or comparison assigns another model per arm.

### 4. Validate

Every model written must be in the set from step 1, with a variant it lists. If a chosen value isn't available, stop and ask again.

### 5. Propose the config

The plugin's entry becomes an object with this shape. Omit a role to leave it on the session model.

```jsonc
{
  "plugins": [
    {
      "package": "<the entry's existing package value>",
      "options": {
        "budget": "large",
        "roles": {
          "feature, refactoring": "<code model>",
          "bug-fix": "<code model>",
          "perf-issue": "<code model>",
          "hillclimb": "<code model>",
          "judgment and prose": "<judgment model>",
          "hardest tasks": "<judgment model>",
          "how explorer": "<code model>",
          "how explainer": "<judgment model>",
          "why investigators": "<code model>",
          "why synthesizer": "<judgment model>",
          "reflect tooling": "<code model>",
          "reflect judgment, divergent, synthesizer": "<judgment model>",
          "arena runners": ["<judgment model>", "<code model>"],
          "arena cross-judge pool": ["<judgment model>", "<code model>"],
          "swarm workers": "<code model>",
          "architect runners": ["<judgment model>", "<code model>"],
          "interrogate reviewers": ["<judgment model>", "<code model>"]
        }
      }
    }
  ]
}
```

Keep the entry's existing `package` value.

Also propose these two settings, and explain each in one line:

```jsonc
{
  "experimental": {
    "subagent_depth": 3,
    "todo": true
  }
}
```

- `subagent_depth: 3` lets a delegate start its own subagents, such as a delegate running the comment reviewer, which runs `/how`. The default of 1 stops that, and pstack then does that work in the delegate itself. Nesting can multiply cost.
- `todo: true` gives agents the `todowrite` tool, which poteto-mode uses to hold each playbook's steps. Without it, the list is a checklist in the reply.

Both are experimental, so OpenCode may change them without notice, and they apply to every agent, not only pstack's. Skip any that already has a value the user set. Never lower a depth the user set higher.

Show the complete diff and ask for approval with the `question` tool, with the settings as a separate choice from the roles. Write only what the user approves.

### 6. Confirm

Tell the user what you wrote, and that it applies to new model requests right away. Re-running this skill updates it. Mention once that the `poteto` agents ask before force-pushes, that a client which auto-approves prompts approves these too, and that `"guardrails": false` in `options` turns the prompts off.

### 7. Offer a verification skill (optional)

Check whether the project has a way to drive the real app for proof (a `verify-*` skill, or an existing harness). If not, offer once: "want a project-local verification skill, so agents can drive the app the way a user does and prove changes work? I can generate one with /create-verification-skill." On yes, load the `pstack-create-verification-skill` skill and follow it. On no, move on without pushing.

### 8. Offer a formal verification skill (optional)

Check whether the project already has a formal verification skill (a project skill that runs a model checker, a proof, or another verifier against the code). If not, offer once: "want a formal verification skill, so agents can prove a key property of your code holds in every case in scope, not only the cases tests reach? I can generate one with /create-formal-verification-skill." On yes, load the `pstack-create-formal-verification-skill` skill and follow it. On no, move on without pushing.
