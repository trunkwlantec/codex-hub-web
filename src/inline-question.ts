type Choice = { label: string; description?: string };
export type InlineQuestion = {
  title: string;
  choices: Choice[];
  recommended?: number;
  markdown: string;
};

function parseQuestion(markdown: string, recommended?: number): InlineQuestion | undefined {
  const [heading, ...lines] = markdown.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const title = /^###\s+(.+)$/.exec(heading)?.[1];
  if (!title) return;
  const choices: Choice[] = [];
  for (const row of lines) {
    const choice = /^(\d+)\.\s+\*\*(.+)\*\*$/.exec(row);
    if (choice && Number(choice[1]) === choices.length + 1 && choice[2].trim()) {
      choices.push({ label: choice[2].trim() });
      continue;
    }
    const last = choices.at(-1);
    const description = /^_(.+)_$/.exec(row);
    if (!last || last.description || !description) return;
    last.description = description[1];
  }
  if (recommended !== undefined && !(recommended >= 1 && recommended <= choices.length)) return;
  return { title, choices, recommended, markdown };
}

// A question in a reply is a suggestion, not an App Server request. Extract
// only complete trailing cards, leaving examples and partial replies intact.
export function questionSuffix(text: string) {
  if (!text.includes(":::question_for_user{") || !text.trimEnd().endsWith(":::")) return;
  const questions: InlineQuestion[] = [];
  let fence = "", start = -1, first = -1, end = 0;
  let recommended: number | undefined;
  for (const match of text.matchAll(/^[^\r\n]+/gm)) {
    const line = match[0].trimEnd();
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2]) fence = "";
      continue;
    }
    if (marker) {
      fence = marker[1];
      start = -1;
      continue;
    }
    const open = /^:::question_for_user\{\s*(?:recommend=(\d+))?\s*\}$/.exec(line);
    if (open) {
      if (text.slice(end, match.index).trim()) questions.length = 0;
      if (!questions.length) first = match.index;
      start = match.index + match[0].length;
      recommended = open[1] ? Number(open[1]) : undefined;
    } else if (line === ":::" && start >= 0) {
      const question = parseQuestion(text.slice(start, match.index).trim(), recommended);
      if (question) {
        questions.push(question);
        end = match.index + match[0].length;
      }
      start = -1;
    }
  }
  if (questions.length && !text.slice(end).trim()) return { body: text.slice(0, first).trimEnd(), questions };
}

export function replyToCopy(text: string) {
  const parsed = questionSuffix(text);
  return parsed ? [parsed.body, ...parsed.questions.map(q => q.markdown)].filter(Boolean).join("\n\n") : text;
}
