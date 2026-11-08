# Set up pstack

In this page you install the plugin, pick which models pstack uses, and run your first task. Setup is one command plus a short conversation.

## Install the plugin

In a terminal, run:

```text
opencode plugin add github:martinthommesen/opencode-pstack
```

OpenCode adds the plugin to your global config and reloads. Nothing changes until you run a pstack command.

## Pick your models

In an OpenCode session, run:

```text
/setup-pstack
```

[`/setup-pstack`](../../skills/pstack-setup-pstack/SKILL.md) detects the models you have access to, asks for a reasoning budget, shows you each role (code delegates, judgment, the review panels), and asks what you want. It shows the exact config change and writes only what you approve, to the plugin's `options` in `~/.config/opencode/opencode.json`. Config changes apply right away, so you don't need to restart.

Until you run it, every role stays on your session's model. pstack won't spend money on a model or send code to a provider you didn't choose. The cost of waiting is that the review panels run the same model twice, so they lose the second opinion a different model gives.

`large` runs at `xhigh` reasoning, and `unlimited` lifts each model to its highest level, up to `max`. `medium` and `small` lower the reasoning and spend fewer tokens. A model that has no variant at the target level uses its nearest one.

You only set what you care about. A role with no value runs on the session model, and so does a role set to `session`. For a panel role the value is a list, and one subagent runs per entry, so the list length sets the panel size. Setup also configures `swarm workers`, the default model for every `/swarm` worker unless a race names a model for each arm.

Setup also proposes two experimental OpenCode settings, and you can decline either:

- `experimental.subagent_depth: 3` lets a delegate start its own subagents. At the default of 1, the delegate does that work itself.
- `experimental.todo: true` gives agents a todo tool. Without it, `/poteto-mode` keeps each playbook's steps as a checklist in its replies.

Both apply to every agent, not only pstack's, and OpenCode may change experimental settings without notice.

## Accept the verification offers, or don't

At the end of setup, `/setup-pstack` looks for a way to prove app behavior in your project, either a `verify-*` skill or an existing harness. If it finds neither, it offers once to generate one with [`/create-verification-skill`](../../skills/pstack-create-verification-skill/SKILL.md).

Say yes and it writes `.opencode/skills/verify-<app>/`, a project-local skill that teaches agents to drive your app the way a user does. It proves the skill works once before handing it over. Say no and setup moves on. You can run `/create-verification-skill` yourself any time. [Verify and ship](./06-verify-and-ship.md#create-a-project-verification-skill) covers it in depth.

If you're new to pstack, say yes. An agent that can check its own work keeps going until the check passes. An agent that can't hands every result back to you to check by hand. Of everything in this guide, the verification skill pays off the most.

Then setup offers once to generate a formal verification skill with [`/create-formal-verification-skill`](../../skills/pstack-create-formal-verification-skill/SKILL.md), unless the project already has one. Tests check the cases someone thought to write. A formal verification skill checks one key property of your code, such as "a job never runs twice at once", in every case within a stated scope. Say yes when your code has concurrency, retries, a state machine, or a parser, where a bug is costly and tests rarely reach it. Otherwise, skip it.

## Keep the cost in check

pstack spends extra tokens on subagents and review panels. That's the price of the rigor. To spend fewer:

- Rerun `/setup-pstack` and pick a smaller reasoning budget or cheaper models. A strong model in the main session with cheaper, faster models in the code roles is a good split.
- Set a role to `session` so it runs on the session's own model.
- Shorten a panel list. Each entry runs one subagent.
- Save `/poteto-mode` for work that needs rigor. A small, obvious edit doesn't.

## Run your first task

Pick something real but small, and describe it the way you'd describe it to a colleague:

```text
/poteto-mode add a --json flag to this command. text output stays byte-identical. verify both.
```

Watch the todo list. Its first items are the matched playbook's steps copied in, the Feature playbook for this prompt. If `/poteto-mode` skips a step, the step stays in the list with `skip: <reason>`, so you can see what it chose not to do.

`/poteto-mode` switches your session to the `poteto` agent, which stays on until you switch away with Tab. From here you can type normal follow-ups, and compaction can't drop the mode.

The `poteto` agents also ask before a force-push and a few other destructive commands. An unanswered question stalls an overnight run, which is what a pause should do. To turn this off, set `"guardrails": false` in the plugin's `options`.

Next: [Route work through `/poteto-mode`](./02-poteto-mode.md).
