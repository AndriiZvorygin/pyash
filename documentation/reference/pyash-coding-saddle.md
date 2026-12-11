# Pyash Coding Saddle

The coding saddle is the web and terminal surface for durable Pyash `duty`
conversations. A duty names one objective and one configured repository on one
worker host. Pyash keeps the durable identity, conversation, status, and shared
session `.pya`; the host worker runs the existing mind and saddle tools inside
that repository. `WorkTask` is the internal persistence contract, not the user
vocabulary.

See the [Coding Saddle Capability Standard](coding-saddle-capability-standard.md)
for the user-facing baseline, current gaps, and acceptance evidence.
For source ownership, test selection, and change workflow, see the
[Coding Saddle maintainer guide](../runbooks/maintaining-coding-saddle.md).

## Run

From the repository root, start a local interactive coding session:

```sh
node command/pyash_saddle.mjs
```

The default mind/model/host come from `configure/default.pya`. Select another
configured Pyash mind interactively with `/mind <name>`. Local startup
overrides may be supplied through `PYA_SADDLE_MIND`, `PYA_SADDLE_MODEL`,
`PYA_SADDLE_HOST`, and `PYA_SADDLE_CWD`; these select an existing Pyash mind
and coding root, they do not start a separate model runtime.

For the Z.AI GLM Coding Plan, add `exists su name zai coding api key ob text
"<your key>" be default ya` to the ignored, permission-restricted
`configure/secret.pya`, then launch with
`PYA_SADDLE_MIND=zai node command/pyash_saddle.mjs`. The Z.AI mind uses the
Coding Plan OpenAI Chat Completions endpoint at
`https://api.z.ai/api/coding/paas/v4`; the saddle streams SSE text and tool-call
deltas while Pyash's mind loop executes its tools. See
[`mind.md`](../mind.md#zai-glm-coding-plan) for details.

For a Z.AI mind, `/model` queries the account's Coding Plan model catalog. When
the lookup succeeds, Pyash also refreshes the local Codex `zai` profile's
`model_catalog_json` file from the returned IDs. Codex itself reads that local
catalog, so open Pyash's `/model` picker before starting regular Codex when you
want its model selector refreshed. A failed lookup leaves the configured model
available and reports the discovery error.

Use `/context` to select a client context budget up to the active model's
verified maximum, or `/context 128K` to set one directly. GLM-4.5/4.5-Air are
capped at 128K; GLM-4.6/4.7, GLM-5/5.1, and GLM-5-Turbo at 200K; and GLM-5.2,
GLM-5.3, GLM-5.3-Flash, and GLM-5.3-FlashX at 1M. Newly listed models without
a verified limit are capped at 128K. Pyash applies the selection to its Z.AI
turns and writes `model_context_window` into the local `zai.config.toml`
profile for future regular Codex sessions. Restart an already-running Codex
session to load the change. This controls the client's context budget; it does
not change the model's provider-side context limit. The Coding Plan model-list
endpoint supplies model IDs only, so context ceilings are tracked separately
from discovery.

For Ollama, `/context` selects a per-request `num_ctx` preset (4K, 8K, 16K,
32K, or 64K); `/context default` removes the override and returns to Ollama's
configured default. This applies to both tool and non-tool turns for the
current saddle session. Larger contexts consume more memory and must fit the
selected model and host. Strata's context is not a per-request API setting: it
is chosen when its server launches, so `/context` reports that limitation
rather than changing or restarting a Housekeeper-managed server.

Use `/think` to pick the supported reasoning mode. Ollama accepts `on` or
`off` and sends its boolean `think` request option. Strata accepts `none`,
`low`, `medium`, or `high` (with `off`/`on` aliases) and sends the documented
OpenAI-compatible `reasoning_effort` field. Z.AI Coding Plan defaults to `low`
and shows the effective effort in `/status`; an explicit `/think` selection is
saved with the active saddle session. MiniMax keeps its provider default until
an effort is selected.

The web app adds a **Duty** mode beside ordinary chat. Choose an online worker
and one of its advertised directories, select the model in the existing model
control, then create a duty with a concise objective and first instruction.
Later messages append to that same duty and session. The mind/model/host
choice is fixed when the duty is created. Use **Accept duty** only after
reviewing the result; acceptance is an operator decision, not an automatic
claim that tests or integration succeeded.

The default filesystem permission is the selected project directory. This is
Pyash tool-root policy, not an operating-system jail: arbitrary child commands
run as the worker's Unix account. Full home-directory access is an explicit
per-duty choice, requires both host policy and worker configuration, and warns
that any account-readable personal files may be exposed. It is never enabled
implicitly. There is no sudo access.

## Controls

Enter submits the current request. While an interruptible response is active,
Enter requests that turn to stop and steers a restarted turn with the original
request plus the new context; multiple steering messages are combined in order.
If the active turn cannot be interrupted, the message waits until Saddle is
ready. The prompt shows `steer N>` while steering. During a response, Tab queues
an ordinary message as a separate request for the end of the turn; the prompt
shows `queue N>`. When idle, Tab completes slash-command names, and repeated
Tab cycles matching commands; it does not complete command arguments. Slash
commands cannot be steered or queued during an active response. Shift+Enter
inserts a newline on terminals that report the standard modified-key sequence;
`Ctrl+J` is the portable newline fallback. `PageUp` and
`PageDown` scroll the conversation; new events
continue to appear while the view is scrolled. `Ctrl+C` writes the existing
Pyash mind-interrupt signal and `Ctrl+D` exits. The terminal uses a full-screen
alternate buffer and restores the shell screen on exit, so its live redraws do
not remain in normal shell scrollback. Assistant Markdown is rendered with
terminal styling; tool output remains plain text. `/status`, `/session`,
`/mind [name]`, `/model <name>`, `/plan`, `/host <url>`, `/discharge`, and
`/exit` are local saddle commands. `/session`
lists conversation files; select one to resume it, or use
`/session <filename>` directly. `/mind` lists configured Pyash minds;
`/mind zai` and `/mind openai` switch the active mind. `/model` changes the
model within that mind. `/plan` shows the current session's coding plan and
`/plan clear` removes that session's plan. For substantial multi-step work the
model can update an ordered plan through the saddle tool map; completed steps
must include validation evidence. Plans are stored in session-isolated
`conduct/coding-saddle-plan-<session-key>.pya` files.

The status header includes `project:` followed by the active absolute working
directory. Relative Bash paths resolve from this directory; `PYA_SADDLE_CWD`
can select it at startup.

Web duty messages can be set to arrive after the current model turn or after
the next completed tool result. The after-tool boundary is applied after the
current provider tool-call batch has returned all its results, preserving the
provider's tool-call protocol. The worker appends that message to the active
agent-house session as a linked session message before requesting the next
model response.

When the selected backend exposes OpenAI-compatible server-sent events, the
saddle renders assistant text as it arrives and continues to show progress and
tool events separately. Z.AI Coding Plan, MiniMax, and other SSE-capable
Chat Completions backends stream response deltas. Housekeeper-managed
Ollama/Strata requests remain buffered by their current job transport.

Context compaction is automatic at 80% of the selected context budget. The
saddle prefers the previous provider-reported input-token count and otherwise
uses a conservative character-based estimate. It writes a continuity summary
to a session-isolated `.pya` checkpoint, keeps up to the latest 12 exchanges in
the active prompt, and reduces that window further if pressure remains high.
The durable transcript remains unchanged. When a local backend has no
configured context size, the estimate uses a conservative 8K-token budget.
After each turn, the terminal reports provider-reported input, cached input,
output, and total tokens when available. Ollama prompt/evaluation counters are
normalized into the same display and the durable usage ledger in the world
newspaper; a provider that supplies no counters remains marked as unreported.

For recognized code-change turns, completion requires a successful edit and a
relevant validation command run afterward with structured exit code `0`, no
signal, and no timeout. The saddle reports the command and its observed result;
missing or failed evidence leaves the task marked incomplete.

After a code-edit turn, the terminal shows a bounded list of changed paths,
including pre-existing worktree paths. It does not print file contents or diff
hunks automatically. Use Bash with `git diff` when you need to inspect content;
the automatic summary excludes credential-like paths and generated session and
usage artifacts.

## Durable state

Conversation records use a readable project-named coding-saddle house beneath
the existing per-project world root. The world root remains scoped to the exact
resolved launch directory; its `.pya` project manifest records that directory,
and `conduct/agent.pya` maps `coding saddle` to the house. On first use, the
legacy `house/coding saddle` is moved when the project house is absent or empty.
If both locations contain data, the project house remains active and the
legacy house is preserved beside it as `house/coding saddle legacy` (or the
next numbered archive name if that path already exists). Their contents are
never merged, so conflicting identity or session records remain intact. An
`identity/HOUSE.md` guide explains the house directories and is injected with
the other identity files; an existing user-authored guide is preserved.

Opening the saddle from another directory starts with that directory's session
history rather than replaying a different project's transcript. Relative file
tool paths resolve from the saddle's project working directory. `~/...` and
explicit absolute paths under the user's home are enabled for saddle read,
write, list, and repair tools. Unprefixed relative paths cannot escape the
project directory with `..`. Shell commands still run from the project
directory under the command sandbox. The active agent's own house is also
included in its command and write roots, so Bash can save durable memory there;
other locations follow the configured and declared roots. A project's selected conversation and its
backend/model choice are saved in `conduct/coding-saddle.pya`, separately from
transcript history. The most recently selected backend, model, host, and
reasoning effort are stored separately as a fallback for a fresh project
session; a saved selection for the current project session takes precedence.
Transcript model records are historical evidence only and never override the
saved selection at startup. The saddle prompt directs the agent, after verified
coding work, to record durable project decisions in the active house's
`memory/MEMORY.md` (using its absolute house path) with the validation command
and session or artifact evidence reference. Routine task notes and unverified
claims do not belong there. The Knowledge Core remains a separate,
evidence-oriented knowledge system. A web duty is represented by the existing durable work-status `.pya`
artifact with `kind: coding-duty` metadata and a session file in its owner's
web assistant area. It does not introduce another queue, model registry, or
runtime. User messages are durable and worker claims are leased; a worker
failure remains visible. Sending a new instruction to a blocked duty resumes
the same duty while retaining its prior messages and failure history.

Tool calls go through `module/saddle_tools.pya`, so command, read,
write, list, and repair continue to use the existing command policy and
checkpoint/newspaper conventions. Each worker processes one turn at a time;
different worker hosts can process independent duties concurrently. Model
requests continue through the selected existing backend and its normal queue.
The terminal and browser are projections, not authoritative transcript or
queue stores.

## Managed command sessions and child coding saddles

The Pyash-facing tool map uses the compositional name `command session` for a
persistent interactive process. Its operations are `command session start`,
`command session read`, `command session write`, `command session size`,
`command session status`, `command session list`, and `command session finish`.
Use `command` for one-shot commands and `web_search` or `web_search_source` for
searches; command sessions are for processes the user needs to keep open and
interact with. A command session starts one command in a persistent PTY under
the selected project root. The working directory defaults to that root. Reads
return output with a cursor; writes forward the provided PTY input as-is,
including control keys and line endings. The PTY layer does not interpret Tab,
Enter, or command text. Pyash command policy checks the initial launch. A
process then runs as the worker's Unix account, with that account's ordinary
operating-system permissions; Pyash tool-root policy does not turn a PTY into
an OS jail. Tool failures are returned to the model as tool results so it can
choose a supported fallback or report the blocker.

The PTY manager is an implementation detail; its existing evidence directory
still uses `terminal/` as a storage path. Direct command-session launches and input/output evidence are appended to
`<world-root>/house/coding saddle/terminal/<terminal-id>.pya`. PTY output is
bounded in memory and each event file has an 8 MiB persistence limit. Input
contents are not copied into the evidence file; the event records its byte
count and SHA-256. A detached manager keeps live PTYs available across saddle
tool calls. A manager restart ends its live PTYs; the `.pya` event files remain
as audit evidence and do not claim that a process can be restored after restart.
The manager's Unix socket is placed in an owner-only directory under the
system temporary directory and scoped to the world and project roots.

`command session start program agent` starts another `pyash_saddle.mjs` process
in a PTY using an existing configured Pyash mind. It assigns a unique `child-*`
session name under that project's coding-saddle house. The canonical child
transcript is `<agent-house>/session/<YYYYMMDD>-child-<id>.pya`; after-tool
messages use linked session-message records in this same file. Use the returned
command-session ID with `command session read` or `command session write` to
communicate with that child. Parent backend permissions are in `agent
delegation configure` in `configure/default.pya`. The default allows Ollama children. A parent-specific
`<backend> allowed models` vector can narrow which child models are permitted.
The child process still uses its configured provider lifecycle and tool map.

After a code-edit turn, the terminal shows a bounded list of changed paths
before the completion evidence. It includes the current shared worktree, so
pre-existing edits can appear alongside this turn's changes. Credential-like
paths and generated session and usage artifacts are excluded. The summary does
not print file contents; inspect a detailed diff with Bash when needed.

## Host Workers

The web server is the durable hub. It stores duty status in its persistent
Pyash `world` directory and keeps each authenticated user's chat history and
workspace in a private assistant-house directory. The primary account can
continue using the existing assistant-house path; other accounts use separate
subdirectories. Each coding host runs
the outbound-polling worker from a Pyash checkout; no inbound SSH, remote tmux
inventory, or second GPU scheduler is used. Configure a distinct worker ID
and token per Unix account. The worker defaults to a stable
`<hostname>-<unix-user>` ID and a `<hostname> (<unix-user>)` label. The hub's
`PYA_DUTY_WORKER_TOKENS` is a semicolon-separated `worker-id=token` list;
`PYA_DUTY_WORKER_USERS` maps each worker ID to its owning Unix account. Keep
both in the web service's secret environment, not in the repository.

On each host, provide a protected environment file to the service manager:

```sh
PYA_DUTY_HUB_URL=https://pyash.zvorygin.ca
PYA_DUTY_WORKER_ID=swac-USER
PYA_DUTY_WORKER_LABEL=swac (USER)
PYA_DUTY_WORKER_TOKEN=<unique-secret>
PYA_DUTY_REPOSITORIES=pyash=/home/USER/src/pyash;website=/home/USER/src/website
PYA_DUTY_STATE_ROOT=/home/USER/.local/state/pyash-duty
PYA_DUTY_HOME_ACCESS=false
```

Repository IDs are the only directory choices advertised to the web UI. Roots
remain private to the authenticated worker protocol. The worker validates each
configured root at startup, advertises a heartbeat, claims only duties assigned
to its ID and allowlist, then synchronizes the same duty session before and
after each mind turn. The worker requires HTTPS away from loopback. Its project
scope roots Pyash tools at the selected directory; setting
`PYA_DUTY_HOME_ACCESS=true` permits opted-in duties to root tools at the Unix
account's home. The hub must separately include that worker ID in
`PYA_DUTY_WORKER_HOME_ACCESS`; neither side alone can enable the option. Run one
worker service per account with a stable unique ID;
different hosts can process independent duties concurrently. The selected
model still uses its normal provider/GPU queue. The hub expires worker presence
after missed heartbeats; a missed claim lease can be retried without creating a
replacement duty.

Start it under the host's normal service manager from the Pyash checkout:

```sh
node command/pyash_duty_worker.mjs
```

For a user-level systemd worker, install `service/pyash-duty-worker@.service`
under `~/.config/systemd/user/`, adjust its checkout path if needed, and enable
the instance matching the env filename, for example
`systemctl --user enable --now pyash-duty-worker@swac.service` for
`~/.config/pyash/duty-worker-swac.env`. Keep that env file readable only by the
worker account. The checkout must have its normal Node dependencies and
configured provider access. The web service must be behind the existing
authenticated reverse proxy. The proxy must strip incoming `X-Pyash-User` and
`X-Pyash-Proxy-Token` headers, then set them from its authenticated account and
a private shared proxy token. Configure `PYA_WEB_PROXY_TOKEN` for both proxy
and web process, `PYA_WEB_AUTH_USERS` as the semicolon-separated map from proxy
login name to Unix account (for example `pyash=htaf`), and
`PYA_WEB_DEFAULT_USER` for the account whose pre-existing assistant history
remains in the original house. Do not enable self-registration. Add a Caddy
login only after the matching Unix account, private user mapping, and separate
worker token/service have been provisioned. Worker API paths may bypass browser
Basic Auth only because the hub verifies their separate per-worker bearer
tokens. User history and workspace paths are application-level partitions;
ordinary web-chat tool calls still execute in the shared web service process.
The live deployment currently maps one login (`pyash`) to one account (`htaf`).
Do not add another login for an untrusted user until web-chat execution is also
dispatched under that user's isolated Unix worker (or an equivalent OS security
boundary). Duty work already runs as the mapped worker account, with that
account's ordinary filesystem permissions and no sudo elevation.

Typical user-service installation commands are:

```sh
mkdir -p ~/.config/systemd/user ~/.config/pyash
install -m 0644 service/pyash-duty-worker@.service ~/.config/systemd/user/
chmod 700 ~/.config/pyash
install -m 600 /secure/path/duty-worker-swac.env ~/.config/pyash/duty-worker-swac.env
systemctl --user daemon-reload
systemctl --user enable --now pyash-duty-worker@swac.service
```

The env file is created from the values above before enabling the service. If
the checkout is not `~/pyash`, adjust `WorkingDirectory` in the installed
unit. The template uses a login shell so account-managed Node installations
such as nvm are available to the service.

## Resume From A Terminal

Set the hub URL and the same authorization header accepted by the authenticated
web endpoint, then attach to the shared conversation from any tmux session:

```sh
pyash resume duty-<id>
```

Set `PYA_DUTY_HUB_URL` and `PYA_DUTY_HUB_AUTHORIZATION` in the shell from your
credential manager or protected shell environment. The latter is the complete
HTTP authorization value (for example, the existing proxy's `Basic ...`
header); never put the password or encoded value in repository files.

The terminal polls the hub and can queue another instruction while a worker is
running. Closing the terminal does not stop the host worker. `/refresh` shows
current status, `/permissions` displays the access scope, and
`/permissions project` or `/permissions home` changes an idle duty's scope;
home access requires an explicit typed confirmation. `/accept` records
operator acceptance when the duty is idle, and `/exit` leaves the durable work
untouched. Use the ID shown in the Duty view;
the literal angle-bracket form is only a placeholder.

These interactive duties are separate from autonomous roadmap work-order
execution: they use the same durable WorkTask status-artifact contract, but do
not claim Sol/Luna planning, independent review, automatic acceptance, or
`automation/roadmap` integration. Those remain governed by the autonomous
runner. A future integration can explicitly hand an accepted duty into that
workflow rather than implying the two paths are already equivalent.

## Provider lifecycle

The saddle shows the current provider and local Pyash GPU queue depth before a
turn. Model loading and residency remain external to Criterion and to this
terminal command. `/discharge` and normal exit use the existing Pyash Ollama
discharge path when the selected backend is Ollama; other providers retain
their own existing lifecycle hooks.
