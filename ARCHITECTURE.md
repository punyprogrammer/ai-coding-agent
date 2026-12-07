# Architecture and logic

This document describes how the coding agent is structured and how a request moves through it. Update it in the same change whenever behavior, tools, sandboxing, prompts, or the agent loop change.

## What it is

A single-process command-line agent. It takes a working directory and a prompt, builds a system prompt, and runs a Vercel AI SDK `ToolLoopAgent` until the model stops calling tools or the step limit is reached. Tools do their work through a sandbox.

Runtime is Bun (`bun run index.ts`). The language model id is the AI Gateway string `anthropic/claude-haiku-4.5`. Dependencies are `ai`, `zod`, and `just-bash`.

## Entry

```text
bun run index.ts [workingDirectory] [prompt...]
```

- Working directory defaults to `process.cwd()`.
- The prompt is `process.argv` from index 3 onward, joined with spaces. If that is empty, the prompt is `Hello`.
- `SANDBOX=just-bash` selects the virtual sandbox. Any other value, including an unset variable, selects the local sandbox.

## Request flow

```text
CLI args
  -> resolve working directory
  -> create sandbox
  -> lifeCycle.afterStart (no hooks are registered)
  -> build tools: read, grep, bash, askUser, todo, webSearch
  -> wrap those with task
  -> buildSystemPrompt(...)
  -> ToolLoopAgent.generate({ prompt })
       prepareCall once, then each step:
         prepareStep prunes and marks cache breakpoints
         model call
         tool execution inside the sandbox
         onStepFinish logs tokens
       stop when the model emits no tool call, or after 100 steps
  -> print the final text and each step's tool calls
  -> lifeCycle.beforeStop, then sandbox.stop()
```

`onStepFinish` writes one line to stderr:

```text
Step N: tool names | input tokens, output tokens, cache read, cache write
```

The final `console.log` of tool calls prints objects, so the terminal shows `[object Object]` for each call.

## Layout

| Path | Role |
| --- | --- |
| `index.ts` | Wires the sandbox, tools, prompt, and agent loop |
| `tools/readTool.ts` | Read a file as numbered lines |
| `tools/grepTool.ts` | Regex search via `grep` |
| `tools/bashTool.ts` | Run one shell command |
| `tools/askUserTool.ts` | Print a multiple-choice question |
| `tools/todoTool.ts` | In-memory task list for multi-step work |
| `tools/webSearchTool.ts` | Tavily web search |
| `tools/tasktool.ts` | Delegate to an explorer or executor subagent |
| `sandbox/sandbox.ts` | `Sandbox` and `SandboxLifeCycle` interfaces |
| `sandbox/local-sandbox.ts` | Host filesystem and `execSync` |
| `sandbox/just-bash-sandbox.ts` | `just-bash` virtual machine |
| `sandbox/local-operations.ts` | `BashOperations` adapter. Not used by `index.ts` |
| `prompt/systemPrompt.ts` | System-prompt sections |
| `prompt/gitBranch.ts` | Current git branch |
| `prompt/projectContext.ts` | Loads `AGENTS.md` |
| `helpers/cache-control.ts` | Anthropic cache breakpoints |
| `config/approval.ts` | Approval predicate. Not called by the bash tool |
| `config/constants.ts` | `SAFE_PREFIXES` for interactive approval |
| `types/types.ts` | `BashOperations` |

## Tools

Every tool is a factory that returns an AI SDK `tool` with a Zod `inputSchema`. The description tells the model when to use it and when to use a different tool. Execution errors are returned as text so the loop can continue.

### read

`createReadTool(cwd, sandbox)` requires a sandbox. It calls `sandbox.readFile(path)`, splits on newlines, and returns `lineNumber: text`.

- `offset` is 1-based. The slice starts at `offset - 1`.
- `limit` defaults to 500 lines.
- A thrown error becomes `error.message`.

`cwd` is accepted and not used. The sandbox resolves the path.

### grep

`createGrepTool(cwd, sandbox)` runs one `grep` command inside the sandbox:

```text
grep -rn --exclude-dir=node_modules --exclude-dir=.git --include='<glob>' -E '<pattern>' '<path>'
```

- Pattern, glob, and path are single-quoted. A `'` in a value is escaped.
- Default glob is `*`. Default path is `.`.
- `-E` is extended regex, so grouping parentheses are valid.
- At most 50 matching lines are returned. A longer result says how many lines were omitted.
- Empty stdout becomes `No matches found.` A non-zero exit with stderr text (folded into `stdout` by the local sandbox) returns that text.

`cwd` is accepted and not used.

### bash

`createBashTool(cwd, sandbox)` runs `sandbox.exec(command)`.

- Exit code `0` returns stdout, or `(no output)`.
- A non-zero exit returns stdout, or `Command failed with exit code N` when stdout is empty.
- A thrown error returns `error.message`.

The description still says an approval mode can block commands. The execute function does not call `createApproval`. `cwd` is accepted and not used.

### todo

`createTodoTool()` keeps one in-memory list for the process. Actions are `add`, `start`, `complete`, and `list`. States are `pending`, `in_progress`, and `completed`. `start` refuses when another item is already `in_progress`. The list is empty again on the next process.

### webSearch

`createWebSearchTool()` posts the query to `https://api.tavily.com/search` with `search_depth: basic`, `max_results: 5`, one chunk per source, and `include_answer: true`. The key is `TAVILY_API_KEY` from the environment. Bun loads `.env` automatically. A missing key returns `Web search is unavailable: TAVILY_API_KEY is not set.` A non-OK response returns the status and the first 300 characters of the body. Each snippet is trimmed to 400 characters.

The description tells the model to use it for versions, docs, and other facts outside the repo, and to use `read`, `grep`, or `bash` for this project's files.

Subagents do not receive `webSearch`.

### askUser

`createAskUserTool()` takes a question and 2 to 4 options. It prints them to stdout and returns `Asked: ... (Awaiting user response.)`. It does not read stdin, so the model is not given the user's choice.

### task

`createTaskTool(sandbox, parentTools)` takes `description` and `subagentType` (`explorer` or `executor`, default `explorer`).

`runSubagent` is generic over the subagent's tool set. Explorer and executor are separate `ToolLoopAgent` instances, so they are not assigned to one empty tool set. Each call uses `generate({ prompt: description })` and returns `[role: N steps]\ntext`, or `role error: ...`.

| Role | Model | Tools | Step limit |
| --- | --- | --- | --- |
| explorer | `anthropic/claude-haiku-4.5` | Its own `read`, the parent's `grep` | 5 |
| executor | `anthropic/claude-sonnet-4.6` | Its own `read`, the parent's `grep`, its own `bash` | 15 |

The explorer cannot write or run commands. The executor can, through the same sandbox. Neither subagent receives `prepareStep`, cache breakpoints, or the parent system prompt. Both instructions say to read each file at most once. The tool does not enforce that.

## Sandbox

`Sandbox` is the boundary for file and command access:

```text
readFile(path) -> string
exec(command) -> { stdout, exitCode }
stop()
```

Optional fields `expiresAt` and `snapshot` exist on the interface. The local sandbox implements both as empty values. The just-bash sandbox omits them.

`SandboxLifeCycle` can define `afterStart`, `beforeStop`, and `onTimeout`. `index.ts` uses an empty object, then calls `afterStart` and `beforeStop` only if those functions are present.

### Local

`createLocalSandbox` uses the host:

- `readFile` is `readFileSync(resolve(workingDirectory, path))`.
- `exec` is `execSync` with a 30 second timeout. Success is exit code 0. A thrown error returns `stdout`, then `stderr`, then `message`, and `status` or `1`.
- `stop` does nothing.

### just-bash

`createJustBashSandbox` mounts the directory at `/home/user/project` inside a `just-bash` overlay. `readFile` and `exec` use that virtual path. `exec` waits for the command and returns its output and exit code.

### Local operations

`createLocalOperations` implements `BashOperations`, which is the same `exec` shape as the sandbox. Nothing in `index.ts` calls it. The bash tool talks to the sandbox directly.

## Prompt

`buildSystemPrompt` pushes these sections into an array:

1. Working directory.
2. Sandbox line, when `sandboxType` is set. `index.ts` always passes `"local"`, including when `SANDBOX=just-bash`.
3. Agency: use tools, do not only describe the plan. The listed tools are whatever `toolNames` contains. `index.ts` passes `read`, `grep`, `bash`, and `webSearch`, so the text does not mention `task`, `askUser`, or `todo`.
4. Current git branch, when `readGitBranch` returns one. That command is `git branch --show-current` with a 5 second timeout. A missing repo or a detached HEAD yields `undefined`, and the line is skipped.
5. Guardrails: small changes, reuse existing patterns, no new dependencies without asking, do not read a file twice, do not delegate the same investigation twice.
6. `AGENTS.md` body, when `getProjectContext` returns one.
7. Verification: run `npx tsc --noEmit` when TypeScript is present, run lint/test/build only when they exist, and do not claim tests passed unless they were run.
8. Ambiguity: search first, then use `askUser` instead of guessing. A task with a path, line, or precise instruction proceeds without asking.

`getProjectContext` calls `readFileSync` on `AGENTS.md` before `existsSync`. A missing file throws before the empty-string return can run.

`buildSystemPrompt` returns those sections joined with newlines. That string is the agent's `instructions`.

## Context control

Two hooks shape the messages sent to the model.

`prepareCall` runs once, before `generate`. This program calls `generate({ prompt })`, so `options.messages` is absent and the hook returns `messages: undefined`.

`prepareStep` runs before every model call, including the tool loop:

1. `pruneMessages` removes `bash`, `grep`, and `webSearch` tool calls and results that sit before the last three messages. `read`, `task`, `askUser`, and `todo` results stay.
2. `addCacheControl` sets `providerOptions.anthropic.cacheControl` to `{ type: "ephemeral" }` on selected messages. Anthropic allows 4 breakpoints. The helper marks every message except the last two, and when that set is larger than 4 it keeps the first message plus the three latest candidates.

Claude Haiku 4.5 caches a prefix only when it is at least 4096 tokens. Shorter requests accept the breakpoint and report cache read 0 and cache write 0.

Subagents do not use these hooks.

## Approval

`createApproval` returns true when a command still needs approval.

| Mode | Decision |
| --- | --- |
| `interactive` | A trimmed command that starts with a `SAFE_PREFIXES` entry does not need approval. The list is `ls`, `cat`, `echo`, `pwd`, `which`, `find`, `head`, `tail`, `wc`, `git log`, `git status`, `git diff`. The match is a string prefix, so `ls` also matches `lsof`. |
| `delegated` | A command that starts with one of the caller-supplied `trust` prefixes does not need approval. An empty list requires approval for every command. |
| `background` | The predicate is always false, so no command needs approval. |

The bash tool does not consult this predicate. Wiring it back means passing the predicate into `createBashTool` and blocking inside `execute` when it returns true.

## Step limit

`stopWhen: stepCountIs(100)` ends the parent loop after 100 model calls. A tool call on the last step still runs. The model does not get another turn after that. Explorer and executor limits are 5 and 15.
