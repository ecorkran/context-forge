---
description: Build a Context Forge context prompt (accepts optional --phase, --slice flags)
argument-hint: [--phase <phase>] [--slice <slice>]
allowed-tools: Bash(cf:*)
---

Use the following as your working context. Confirm receipt with a one-line summary: "Context loaded: {project} | {phase} | {slice}" — then follow the instruction prompt. Where it states a condition under which to stop, stop only if that condition is actually met.

!`cf build $ARGUMENTS --json`
