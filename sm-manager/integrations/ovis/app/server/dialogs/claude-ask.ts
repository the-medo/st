import { claudeWordsAbove } from "./claude.ts";
import { piActiveTab } from "./pi-ask-tabs.ts";
import { ANSI_RE, KEY, editorRowsMatch, findLastIndex, finishPrompt, isDivider, joinWrapped, keySteps, menuRows, navigationKeys, own, screenWidth, sequentialRows, type AnswerStep, type ParsedPrompt } from "./shared.ts";

// Claude Code 2.1.341. Narrow panes omit the navigation hints. The editor names the
// user's external editor and may wrap that hint onto another line.
const HINT = /^(?:↑\/↓ to navigate · )?(?:←\/→ to switch · )?(?:enter to (?:select|confirm|submit)|space to toggle)(?: · ctrl\+g to edit in .+)? · esc to cancel$/i;
const HEADING = /^\s*Ask(?: · .+| {2,}\S.*)$/;
export const CLAUDE_ASK_TABS = /^ *Ask {2,}\S/m;

export function claudeAskFrame(screen: string) {
  const lines = screen.replace(ANSI_RE, "").trimEnd().split(/\r?\n/);
  const end = lines.length;
  let hint = end;
  // Start at the first matching line: a wrapped suffix can also be a short hint by itself.
  for (let i = Math.max(0, end - 4); i < end; i++) {
    const text = lines.slice(i).map(line => line.trim()).join(" ");
    if (lines[i]!.trim() && (HINT.test(text) || /^esc to cancel$/i.test(text))) { hint = i; break; }
  }
  if (hint === end) return null;
  const header = findLastIndex(lines.slice(0, hint), line => HEADING.test(line) || isDivider(line));
  if (header >= 0 && HEADING.test(lines[header]!)) return { lines, header, hint };
  // A cut-off Ask form must not become a generic menu that types the editor's number.
  return lines.slice(header + 1, hint).some(line => /^\s*(?:❯\s*)?\d+\. (?:\[[ ✔]\] )?Type something else\s*$/.test(line))
    ? { lines, header: -1, hint } : null;
}

function askTabs(colored: string) {
  const line = colored.replace(ANSI_RE, "");
  const single = /^\s*Ask · (.+)$/.exec(line);
  if (single) return { labels: [single[1]!], index: 0, steps: undefined, identity: single[1]! };
  const labels = line.trim().split(/ {2,}/).slice(1);
  if (labels.length < 3 || labels.at(-1) !== "Submit") return null;
  let offset = line.indexOf("Ask") + 3;
  const markers = labels.map(label => {
    const at = line.indexOf(label, offset);
    offset = at + label.length;
    return at;
  });
  const index = piActiveTab(colored, markers, "inverse");
  const steps = labels.map((text, i) => ({ label: text.replace(/ ✔$/, ""), answered: text.endsWith(" ✔"), current: i === index,
    ...(index !== null && i !== index ? { can_navigate: true } : {}) }));
  return { labels: steps.map(step => step.label), index, steps: index === null ? undefined : steps, identity: JSON.stringify(steps.map(step => step.label)) };
}

export function parseClaudeAsk(screen: string, { lines, header, hint }: NonNullable<ReturnType<typeof claudeAskFrame>>): ParsedPrompt | null {
  if (header < 0) return null;
  // Tabs wrap as a group over the blank line before the question on a phone-width terminal.
  let afterBar = header + 1;
  while (afterBar < hint && lines[afterBar]!.trim()) afterBar++;
  const tabs = askTabs(screen.split(/\r?\n/).slice(header, afterBar).join(" "));
  if (!tabs) return null;
  const action = findLastIndex(lines.slice(0, hint), line => Boolean(line.trim()));
  const next = /^\s*(❯\s+)?(Next|Submit)\s*$/.exec(lines[action] ?? "");
  const end = next ? action : hint;
  const rows = menuRows(lines, afterBar, end);
  if (rows.length < 2 || !sequentialRows(rows)) return null;
  const selected = rows.flatMap((row, i) => row.selected ? [i] : []);
  if (next?.[1]) selected.push(rows.length);
  if (selected.length !== 1) return null;
  const cursor = selected[0]!;
  const labels = rows.map(row => row.label);
  const head = lines.slice(afterBar, rows[0]!.lineIndex).filter(line => line.trim());
  const width = screenWidth(lines);
  const nav = tabs.steps && tabs.index !== null ? { claudeTabs: { index: tabs.index, identity: tabs.identity } } : {};
  const hintText = lines.slice(hint).map(line => line.trim()).join(" ");
  const editing = /ctrl\+g to edit in/i.test(hintText);
  // In the write-in row arrows move the text caret rather than switching tabs.
  const steps = tabs.steps && {
    steps: editing ? tabs.steps.map(step => ({ ...step, can_navigate: false })) : tabs.steps,
    can_step_back: !editing && tabs.index! > 0,
  };
  const hash = { steps: undefined, can_step_back: undefined, default_option_indices: undefined, default_custom_text: undefined,
    call: JSON.stringify([tabs.identity, tabs.index]) };

  if (!next && labels.length === 2 && labels[0] === "Submit answers" && labels[1] === "Cancel" && tabs.labels.at(-1) === "Submit"
    && (tabs.index === null || tabs.index === tabs.labels.length - 1)) {
    const answers: { question: string; answer: string }[] = [];
    const notes: string[] = [];
    for (const line of head) {
      const field = tabs.labels.slice(0, -1).find(label => line.trimStart().startsWith(label + ":"));
      if (field) answers.push({ question: field, answer: line.trim().slice(field.length + 1).trim() });
      else if (answers.length) answers.at(-1)!.answer += " " + line.trim();
      else notes.push(line.trim());
    }
    return finishPrompt("claude", { kind: "menu", title: own("Review your answers"), question: own("Submit these answers?"),
      body: notes.join("\n") || null, answers, options: rows.map(row => ({ label: row.label, description: null })),
      multi_select: false, custom_option_index: null, ...steps,
    }, { responder: "claude-submit", menuLabels: labels, selectedIndex: cursor, checkedOptionIndices: [], customMenuIndex: null, rejectWithEscapeIndex: null, ...nav }, hash);
  }

  const other = rows.length - 1;
  const editor = rows[other]!;
  const multi = next !== null;
  const customRows = [editor.label.replace(/\s+✔$/, ""), ...lines.slice(editor.lineIndex + 1, end).map(line => line.trimStart())];
  while (customRows.length > 1 && !customRows.at(-1)) customRows.pop();
  const draft = customRows.join(" ").trim();
  const placeholder = "Type something else";
  // A narrow pane wraps the idle placeholder, then clips it with an ellipsis when its editor gains focus.
  const hasDraft = draft !== placeholder && !(editing && draft.endsWith("…") && placeholder.startsWith(draft.slice(0, -1)));
  const question = joinWrapped(head, width);
  if (!question || (editing && cursor !== other) || (tabs.labels.length > 1 && tabs.index === tabs.labels.length - 1)
    || (!editing && !editor.checked && !editor.label.endsWith(" ✔") && hasDraft)
    || rows.some(row => /^\s*(?:❯\s*)?\d+\. \[[ ✔]\] /.test(lines[row.lineIndex]!) !== multi)) return null;

  const choices = rows.slice(0, other);
  const checked = choices.flatMap((row, i) => row.checked ? [i] : []);
  const prepare = (indices: readonly number[]) => {
    let at = cursor;
    const keys: string[] = [];
    for (const [i, row] of choices.entries()) {
      if (row.checked === indices.includes(i)) continue;
      keys.push(...navigationKeys(i - at), KEY.space);
      at = i;
    }
    return { keys, at };
  };
  const title = tabs.index === null ? own("Question") : tabs.labels.length === 1 ? tabs.labels[0]! :
    own("{label} · {n} of {total}", { label: tabs.labels[tabs.index]!, n: tabs.index + 1, total: tabs.labels.length - 1 });
  const parsed = finishPrompt("claude", {
    kind: "question", title, question, body: null, options: choices.map(row => ({ label: row.label.replace(/\s+✔$/, ""), description: row.description ?? null })),
    multi_select: multi, custom_option_index: other, ...steps,
    ...(multi ? { checks_with_text: true, default_option_indices: checked } : {}),
    ...(hasDraft ? { default_custom_text: draft } : {}),
  }, {
    responder: "claude-question", claudeAsk: true, menuLabels: [...labels, ...(next ? [next[2]!] : [])], selectedIndex: cursor,
    checkedOptionIndices: checked, customMenuIndex: other, rejectWithEscapeIndex: null, ...nav,
    multiSteps(indices) {
      const { keys, at } = prepare(indices);
      // Removing a previous write-in clears its checked editor before confirming.
      if (hasDraft) keys.push(...navigationKeys(other - at), "ctrl+k", "ctrl+u", KEY.down);
      else keys.push(...navigationKeys(rows.length - at));
      return keySteps([...keys, KEY.enter]);
    },
    customSteps(text, indices = checked): AnswerStep[] {
      const { keys, at } = prepare(indices);
      keys.push(...navigationKeys(other - at));
      if (hasDraft) keys.push("ctrl+k", "ctrl+u");
      return [...keySteps(keys), { text }, ...keySteps(multi ? [KEY.down, KEY.enter] : [KEY.enter])];
    },
  }, hash);
  const words = claudeWordsAbove(lines, header);
  if (words) parsed.screen_words = words;
  parsed.customEditorMatches = ({ prompt, text }, position) =>
    prompt.id === parsed.id && (position === "submit" && multi ? cursor === rows.length : cursor === other && editing)
    && (!multi || editor.checked) && editorRowsMatch(customRows, text);
  return parsed;
}
