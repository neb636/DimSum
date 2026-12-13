<!-- Source: Codex session 01a27147-fe8c-7180-a4ba-17064e37a788 ("Explore session cost tracking"), proposed plan saved verbatim. -->

# Live session usage for Claude Code and Codex

## What DimSum will show

Add a **Session usage** control beside the agent’s status, including when the composer is collapsed. Show a compact dollar estimate when available and a measured token count otherwise. The popover shows input, output, cache usage, and how the estimate was calculated. The existing **Usage** popover continues to show account-wide limits and resets.

- **API usage:** Show the CLI’s reported estimate or calculate an estimate from measured tokens and published rates. Identify the pricing basis in the details.
- **Subscription usage:** Show measured tokens and the API-equivalent estimate. The estimate describes what the same work would cost at API rates. Account-wide quota percentages, purchased credits, and overages are tracked separately by providers and cannot be reliably allocated to a session. Show the billing mode only when the session supplies reliable evidence. [Claude Code cost reporting](https://code.claude.com/docs/en/costs) · [Codex credit pricing](https://learn.chatgpt.com/docs/pricing) · [CodeBurn’s subscription approach](https://codeburn.app/agent/docs/plans)
- Launch with Claude Code and Codex. Update as the CLI reports usage, including for prompts typed directly in its terminal. Show unavailable data explicitly and preserve a real zero when the provider reports one.

## Collection and integration

- **Claude Code:** Extend the existing status-line integration to read `session_id` and `cost.total_cost_usd` through a per-launch channel. Preserve the user’s status-line command and the global quota feed. Read measured token counts from the matching local transcript, deduplicating streamed copies by message ID. Label the token breakdown as main-conversation usage where child transcript coverage is incomplete. Use the CLI’s reported cost as-is, including when an organization configures its own rates. [Claude Code status-line payload](https://code.claude.com/docs/en/statusline) · [CodeBurn’s Claude parser notes](https://github.com/getagentseal/codeburn/blob/main/docs/providers/claude.md)
- **Codex:** Read the full thread ID from the native CLI footer. For DimSum-launched sessions, add the ID through a launch-only override after resolving the effective built-in footer configuration. Preserve configured items and leave custom footer providers alone. Match the exact ID to the local rollout, never the newest file in a folder. Aggregate response usage by response ID and use cumulative deltas for older records, counting each response once. Apply a bundled, dated Standard API rate table to recognized models, accounting for cached input and reasoning already included in output. Show tokens alone when pricing coverage is incomplete. [Codex CLI footer controls](https://learn.chatgpt.com/docs/developer-commands) · [Codex rollout accounting](https://github.com/getagentseal/codeburn/blob/main/docs/providers/codex.md) · [OpenAI API pricing](https://developers.openai.com/api/docs/pricing)
- Keep collection in the main-process provider adapters. Add an optional usage snapshot and sequenced update to the existing agent session API. Send only normalized metrics to the renderer and register the control through a session-strip widget slot. Reset the displayed metrics when the CLI switches conversations and stop readers when the session closes. Collection reads local CLI data and sends no prompts. Update the user guides and document the widget slot in the SDK guide.

## Verification and delivery

- Use simulated CLIs and recorded payloads to verify API and subscription labels, concurrent sessions in the same folder, resume and conversation switching, duplicate and partial records, cache accounting, missing prices, and keyboard access in both composer states. Run type checking, lint, a build, and focused QA, including the existing global usage flow.
- Verify Codex’s footer binding with the installed CLI if recorded output cannot establish it. A live check starts without a prompt and stops at any login or trust prompt.
- After implementation and QA, open a **ready-for-review PR** summarizing the change and verification. Follow `ship-pr` to handle Codex review through a clean result and leave the PR open for human review.

The plan assumes the session controls are the primary location and uses API-equivalent dollars as the first subscription metric. This planning turn made no repository changes and opened no PR.
