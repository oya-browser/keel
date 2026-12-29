# Chat interface

First-run setup, new-project setup and Settings include **Chat interface**. Formatted chat is the default for new installs. Choose Terminal to keep using each agent's interactive CLI. The preference is stored locally as `keel.chat-interface` (`chat` or `terminal`); saved lanes retain their own choice, and lanes from earlier versions retain Terminal.

To switch from Terminal to Chat, choose **Chat** above the conversation or **Switch to formatted chat** in the lane menu. The menu works in Coding Mode too. You can also right-click a lane in the sidebar, use **Apply to current lane** in Settings, or choose **Continue this task in chat** in Corrections.

If the agent terminal is open, copy any unsent terminal text first. **Exit and switch** interrupts the agent and opens the saved conversation in Chat. If it still hasn’t exited after 10 seconds, **Force close and switch** ends that agent and its running commands. Unsaved work can be lost. Shell tabs stay open. Cancel before confirming to leave the terminal untouched. Canceling during shutdown stops the switch but cannot undo an interrupt already sent.

If the agent hasn’t reported a conversation ID, **Start new chat** opens a fresh conversation with the same provider in the same checkout. Choose **Cancel** to stay in Terminal if you need that history. Resolve unconfirmed messages first. Conversations running in another terminal cannot be stopped from here.

To switch from Chat to Terminal, finish or stop the current turn and resolve any unconfirmed submission first.

Formatted chat supports Markdown and code copying, expandable tool output and reasoning, file references, attachments, model selection, Plan/Build modes, provider approvals and questions, queued messages, Stop, and per-lane drafts. Enter sends; Shift+Enter inserts a newline. The virtualized transcript follows output only while at the bottom. Provider-specific interactive CLI screens remain available through Terminal; formatted chat does not claim full CLI command parity.

The daemon owns persistent provider processes: the Claude Agent SDK and Codex App Server. UI disconnects do not stop turns. Submissions use durable IDs, and reconnecting clients replay ordered events from a private journal outside the repository. A daemon restart marks an unfinished turn interrupted instead of rerunning it. Repeating an unconfirmed submission uses its original ID.

## Development

`make dev` stages the helper and a local Node executable automatically. Release workflows stage checksum-verified standalone Node binaries; users do not need Node or pnpm. They still need the selected provider CLI and its authentication.

- `make check`: Rust, frontend, provider-adapter tests and bundle budget.
- `cd desktop && pnpm test:runtime`: isolated Codex protocol tests.
- After `cargo build -p keel` and `pnpm runtime:build` in `desktop/`, `python3 desktop/scripts/chat/smoke.py` exercises both authenticated providers through the daemon. This optional check consumes model tokens; pass `claude` or `codex` to test one.
- With Vite running, `/scripts/chat/check.html` provides a deterministic 300-turn, three-lane UI fixture. It mocks sending and never launches an agent.

Runtime source lives in `desktop/runtime/`; its generated bundle and staged binaries are ignored. `pnpm runtime:stage <target-triple>` prepares a release target; no argument uses the developer's local Node binary.
