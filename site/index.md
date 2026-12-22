---
layout: home
title: DimSum
titleTemplate: A local workbench for coding agents

hero:
  name: DimSum
  text: A workbench for the coding agents you already use
  tagline: Run Claude Code, Codex, GitHub Copilot CLI and OpenCode in their own terminals, with a prompt composer, an editor, source control, worktrees and your own tools around them. Everything stays on your computer.
  actions:
    - theme: brand
      text: Get started
      link: /install
    - theme: alt
      text: What is DimSum?
      link: /introduction
    - theme: alt
      text: GitHub
      link: https://github.com/neb636/DimSum

features:
  - title: The real CLIs
    details: Each session is the agent's own interactive CLI, with its permissions, approvals and slash commands. DimSum never replaces it or calls a model behind your back.
    link: /guide/agent-sessions
    linkText: Agent sessions
  - title: A composer for prompts
    details: Draft while the agent works, attach and mark up screenshots, and add personas and team instructions with a click.
    link: /guide/personas-instructions
    linkText: Personas and instructions
  - title: Worktrees for parallel agents
    details: Give each session its own branch and folder, see which pull request it became, and clean up the ones you no longer need.
    link: /guide/worktrees
    linkText: Worktrees
  - title: See and undo each turn
    details: The session overview shows what you asked, what the agent said and did, and which files each turn changed, with Undo turn.
    link: /guide/session-activity
    linkText: Session overview
  - title: Tasks without leaking keys
    details: Declare scripts, dev servers and interactive programs in a JSON file. You approve each command, and agents never see a secret.
    link: /guide/tasks
    linkText: Tasks and secrets
  - title: Extensions that reload as you save
    details: Add views, panels, file viewers, commands and send checks in TypeScript, or ask an agent to write them for you.
    link: /extend/
    linkText: Extensions
---

<div class="home-sections">

## Start here

- [Install DimSum](/install) and [start your first session](/first-session). It takes about five minutes if you already use an agent CLI.
- Learn [the window](/guide/workbench), [the composer](/guide/agent-sessions#the-composer) and the [command palette](/guide/command-palette).
- Run several agents at once in [worktrees](/guide/worktrees).

## Share a setup with your team

- Check in [instructions](/guide/personas-instructions#instructions), [tasks](/guide/tasks) and [key bindings](/guide/command-palette#keys) under `.dimsum/`: see [Configuration files](/configure/config-files).
- [Write an extension](/extend/first-extension), or start from a [recipe](/extend/recipes) for game, data or hardware work.

## Local first

DimSum has no account and sends no telemetry. It runs on your computer, uses the accounts your CLIs are already signed in to, and keeps your drafts and layout in your own profile. [What DimSum stores and sends](/reference/privacy).

</div>
