import { tool } from "ai";
import z from "zod";

const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
const MAX_RESULTS = 5;
const SNIPPET_LIMIT = 400;

interface TavilyResult {
  title?: string;
  content?: string;
  url?: string;
}

interface TavilyResponse {
  answer?: string;
  results?: TavilyResult[];
}

export function createWebSearchTool() {
  return tool({
    description: `Search the public web for facts that are not in this repository.
WHEN TO USE: current library versions, release notes, API docs, error messages from the internet, and anything that can change after training.
WHEN NOT TO USE: questions about this project's files, symbols, or commands. Use read, grep, or bash for those.
DO NOT USE FOR: reading or editing local files, or repeating a search already run in this session.
EXAMPLES: "current Vercel AI SDK version", "Tavily search API max_results".`,
    inputSchema: z.object({
      query: z.string().describe("A specific web search query"),
    }),
    execute: async ({ query }) => {
      const apiKey = process.env.TAVILY_API_KEY;
      if (!apiKey) {
        return "Web search is unavailable: TAVILY_API_KEY is not set.";
      }

      try {
        const response = await fetch(TAVILY_SEARCH_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            query,
            search_depth: "basic",
            max_results: MAX_RESULTS,
            chunks_per_source: 1,
            include_answer: true,
          }),
        });

        if (!response.ok) {
          const detail = (await response.text()).slice(0, 300);
          return `Web search failed (${response.status}): ${detail}`;
        }

        const data = (await response.json()) as TavilyResponse;
        const lines = (data.results ?? []).slice(0, MAX_RESULTS).map((result, index) => {
          const snippet = (result.content ?? "").replace(/\s+/g, " ").slice(0, SNIPPET_LIMIT);
          return `${index + 1}. ${result.title ?? "(no title)"}\n${result.url ?? ""}\n${snippet}`;
        });
        const answer = data.answer ? `Answer: ${data.answer}\n\n` : "";
        return answer + (lines.join("\n\n") || "No results.");
      } catch (error) {
        return error instanceof Error ? error.message : "Web search failed.";
      }
    },
  });
}
