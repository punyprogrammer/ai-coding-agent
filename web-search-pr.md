## Web search

The agent can look up facts that are not in the repository. `webSearch` (`tools/webSearchTool.ts`) calls the Tavily Search API and is registered on the parent agent. Explorer and executor subagents do not receive it.

Set `TAVILY_API_KEY` in `.env`. Bun loads that file automatically. The key is not stored in source. If it is missing, the tool returns `Web search is unavailable: TAVILY_API_KEY is not set.`

Each call uses `search_depth: basic`, at most 5 results, one chunk per source, and Tavily's short answer when one is returned. Snippets are trimmed to 400 characters. A failed request returns the HTTP status and the first 300 characters of the body.

The system prompt lists `webSearch` next to `read`, `grep`, and `bash`. The tool description sends the model to the web for versions, release notes, and API docs, and back to `read`, `grep`, or `bash` for this project's files. Older `webSearch` results are pruned with `bash` and `grep` (`before-last-3-messages`).

## Sample questions

These are outside the repo, so the step log should show `webSearch`:

```bash
bun run index.ts . "What is the current stable version of the Vercel AI SDK, and what Node.js version does it require? Use webSearch. Do not read project files."
```

```bash
bun run index.ts . "Look up the Tavily Search API max_results limit from the docs and quote it. Use the webSearch tool only."
```

This one is about a file in the project, so the step log should show `read` and not `webSearch`:

```bash
bun run index.ts . "What does the start action in tools/todoTool.ts reject?"
```

## What to check

- [ ] The first two runs print `Step N: webSearch` on stderr.
- [ ] The answer includes a short Tavily answer or numbered titles and URLs.
- [ ] The todo-tool question does not call `webSearch`.
- [ ] Unsetting `TAVILY_API_KEY` returns the unavailable message and the process still exits.
