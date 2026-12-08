export interface PromptContext {
  workingDirectory: string;
  sandboxType: string;
  toolNames: string[];
  gitBranch?: string;
  projectContext?: string;
  verificationCommands?: string[];
}

export function buildSystemPrompt(context: PromptContext) {
  const sections: string[] = [];
  sections.push(
    `You are a coding agent working in: ${context.workingDirectory}`,
  );
  if (context.sandboxType) {
    sections.push(`Sandbox: ${context.sandboxType}`);
  }
  sections.push(`
    # Agency
    - USE your tools. Read files, search code, run commands, then answer.
    - Do NOT explain what you WOULD do. Actually do it.
    - Available tools: ${context.toolNames.join(", ")}
    - Search before reading. Use grep first, then read only what you'll change.
    - Don't read files "just in case." Read what you need when you need it.`);
  if (context.gitBranch) {
    sections.push(`- Current Git Branch: ${context.gitBranch}`);
  }
  sections.push(`
    # Guardrails
    - Prefer simple, minimal changes
    - Search before creating, and reuse existing patterns
    - No new dependencies without asking
    - Read each file at most once. Use the earlier result instead of reading it again.
    - Do not delegate the same investigation twice. Use the earlier subagent result.`);
  if (context.projectContext) {
    sections.push(`
    # Project Instructions (from AGENTS.md)
    ${context.projectContext}`);
  }
  const gates = context.verificationCommands?.length
    ? context.verificationCommands
        .map((command, index) => `${index + 1}. \`${command}\``)
        .join("\n")
    : "(no verification commands discovered for this project)";
  sections.push(`
    # Verification
    After making changes, verify your work by running these gates in order:
${gates}

    Run each gate, capture the output, and report what passed and what didn't.

    Distinguish failures you caused from failures that were already there:
    - "Ran tsc: passed."
    - "Ran npm test: 47 passed, 3 failed. The 3 failures are pre-existing in user.test.ts and unrelated to my changes."

    Do NOT claim "tests pass" without running them. Do NOT inflate partial
    verification into a blanket success claim.`);
  // add ambuiguity
  sections.push(`
    # Handling Ambiguity
    When the task is ambiguous or has multiple valid approaches:
    1. Search the code or docs to gather context first
    2. Use askUser to let the user choose. Do NOT guess.
    3. Examples: "add auth" -> ask OAuth or JWT; "set up a db" -> ask Postgres or SQLite
     
    Specific tasks (with file paths, line numbers, or precise instructions) do not
    need askUser. Act directly.`);
  return sections.join("\n");
}
