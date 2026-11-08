### Autonomous run

**You own the exit condition. Define done, then drive to it without stopping.**

1. State the exit condition as a checkable predicate before the first iteration (tests green, repro fixed, all N PRs merged, pixel-diff zero).
2. Arm the wake mechanism. For an exit condition you can check, start a goal from the shell: `opencode api session.command --param sessionID="$OPENCODE_SESSION_ID" --data "$(jq -n --arg text '<exit condition>' '{name:"goal",text:$text}')"`. OpenCode's built-in `/goal` then has a reviewer check the conversation against the objective at the end of each turn and tell you to continue until it's met. The reviewer only trusts evidence it can see, so show command output. An event to watch (CI, a merge, a ref advancing) gets a background `shell` watcher, whose exit wakes you. With no event, use a background `sleep`, sized to when the result is worth re-checking, and rearm it each time it wakes you. Treat a background wait as lost if the OpenCode service restarts. Pick each subagent's reasoning level for the job, per the Subagents section.
3. Each iteration makes the smallest change the evidence justifies, verifies it against the predicate, commits if it advanced, discards changes that didn't help. Belt-and-suspenders that "might help" gets reverted, not left to ride.
   Sequence the work via the **pstack-principle-sequence-verifiable-units** skill, verifying each unit before the next instead of batching checks at the end.
4. Mid-run discoveries that support the goal are yours. Address broken skills, related bugs, flaky verifiers, review noise, tooling failures, orphaned follow-ups, and fixable drift yourself via poteto-mode. Put out-of-band fixes in their own PR. Do not park reversible work for the human or use the `question` tool. Surface only irreversible actions, genuine product or preference calls no experiment can settle, or a real dead end. Keep the predicate as the main drive, and return to it after each side fix.
5. Checkpoint every iteration via the **pstack-show-me-your-work** skill, a row for what changed and whether the predicate moved.
6. Stop when the predicate is met. A plateau is not a stop, so keep going and pivot your approach to push past it. Surface a genuine dead end rather than spinning, and never relax the predicate to declare victory.

**Reply:** the exit condition, iterations run, what landed, what was discarded, final predicate state.
