import type { DialogReader } from "./registry.ts";
import {
  ANSI_RE,
  KEY,
  NUMBERED_OPTION_RE,
  PROMPT_LINE_RE,
  SOLID_RULE_RE,
  cleanLine,
  editorRowsMatch,
  findLastIndex,
  finishPrompt,
  isDivider,
  joinWrapped,
  keySteps,
  navigationKeys,
  normalizeText,
  own,
  screenWidth,
  wrapped,
  type AgyEditorDraft,
  type AnswerStep,
  type CardWords,
  type ParsedPrompt,
  type PromptDraft,
} from "./shared.ts";

/**
 * Antigravity CLI's (`agy`) `ask_question` TUI (`third_party/jetski/cli/model/ask_question.go`):
 *
 *   Question
 *   ────────────────────────────────────────
 *
 *   Question 1/2: Which test runner should we use?
 *
 *   ▸ 1. (Recommended) Bun test
 *     2. Vitest
 *     3. Write-in...
 *
 *   ↑/↓ Navigate · → Next · enter Submit · esc Skip
 *
 * Antigravity 1.5.6+ names Enter `Select` on a single question asked alone (`↑/↓ Navigate · enter Select · esc Skip`).
 * Multi-select questions prefix each choice with `[x] ` or `[ ] ` (never the `Write-in...` row)
 * and add `space Toggle` to the hint bar. Questions revisited with `← Back` after a single-choice
 * answer prefix the chosen row with `✓ `; a confirmed write-in replaces `Write-in...` with `✓ <preview>`.
 * When the conversation has artifacts, `HasArtifacts` appends `<key> Review` after `esc Skip`.
 */
export const AGY_ASK_HINT_RE = /↑\/↓\s+Navigate\b[\s\S]*?\benter\s+(?:Submit(?:\s+All)?|Select|Write-in)\b[\s\S]*?\besc\s+Skip\b/i;

const AGY_WRITE_IN_HINT_RE = /\benter\s+Submit(?:\s+All)?\s*·\s*esc\s+Back\b/i;

/**
 * Antigravity CLI's `ToolConfirmationModel` (`third_party/jetski/cli/model/tool_confirmation.go`) hint bar:
 * `↑/↓ Navigate`, optionally followed by `tab Amend`, `f full diff`, `ctrl+g edit/expand command`, and `<key> Review`.
 */
export const AGY_CONFIRM_HINT_RE = /^↑\/↓\s+Navigate(?:\s*·\s*(?:tab\s+Amend|f\s+full diff|ctrl\+g\s+edit\/expand command|\S+\s+Review))*$/i;

/**
 * Antigravity CLI's `WorkspaceTrustModel` (`third_party/jetski/cli/model/workspace_trust.go`) hint bar.
 */
export const AGY_TRUST_HINT_RE = /^↑\/↓\s+Navigate\s*·\s*enter\s+Confirm$/i;

const AGY_AMEND_HINT_RE = /^enter\s+Submit$/i;
const AGY_REVIEW_TAIL_RE = /^(?:·\s*)?(?:\S+\s+)?Review$/i;
const AGY_ESC_DISABLED_RE = /^Esc disabled during file edits — press \d+ to accept or \d+ to reject\.$/i;
const AGY_AUTO_DEFAULT_HELPER_RE = /^To make Auto the default, use \/config\b/i;
const AGY_AUTO_APPROVE_HINT_RE = /^shift\+tab\s+to\s+auto-approve\s+file\s+edits$/i;

const AGY_CONFIRM_QUESTION_RE = /^(?:Accept this file edit|Allow creation of this file|Allow access to this (?:file|URL)|Allow calling this tool|(?:🔓\s*)?Allow sandbox bypass for command execution|Run this command|Allow administrator elevation|Grant requested permission|Do you want to proceed)\?$/u;
const AGY_TRUST_QUESTION = "Do you trust the contents of this project?";

/** Shell prompt with `user@host:dir$ ...` that `PROMPT_LINE_RE` alone does not catch when a command follows `$`. */
const SHELL_USER_PROMPT_RE = /^\S+@\S+:[^$#]*[$#](?:\s|$)/;

/**
 * Antigravity's built-in status row (`StatusLineModel.RenderBuiltIn`): optional vim mode (`-- INSERT --`),
 * optional agent mode (`plan`, `auto`, `accept-edits`, `best-of-n`), left hint (`esc to cancel`, `? for shortcuts`,
 * `Hold Shift (or Alt) to select text`, `Press ↑ to edit queued messages`, etc.), and right-aligned model/effort/status.
 */
const AGY_STATUS_LEFT_RE = /^\s*(?:-- (?:INSERT|VISUAL|V-LINE) --\s+)?(?:(?:plan|auto|accept-edits|best-of-n)\s*(?:·\s*)?)?(?:esc to cancel\b|\? for shortcuts\b|Hold Shift \(or Alt\) to select text\b|Press \S+ to edit queued messages\b|press \S+ again to (?:send command to background|exit)\b|activated (?:code search|bash) mode\b)/i;
const AGY_STATUS_MODE_RE = /^\s*(?:-- (?:INSERT|VISUAL|V-LINE) --\s+)?(?:plan|auto|accept-edits|best-of-n)(?:\s{2,}\S.*)?$/i;
const AGY_STATUS_RIGHT_RE = /^(?:\s{20,}\S|\s*(?:.*·\s*(?:low|medium|high|xhigh|max|minimal|off|none|thinking|remote)\b.*|\(initializing\.\.\.\).*|.*(?:\d+\s+(?:task|subagent)\(s\)|AI Credits:\s*\d+|\/credits to add more).*))$/i;

function isAgyStatusRow(rawLine: string): boolean {
  const plain = rawLine.replace(ANSI_RE, "");
  const trimmed = plain.trim();
  if (!trimmed || PROMPT_LINE_RE.test(trimmed) || SHELL_USER_PROMPT_RE.test(trimmed)) return false;
  return AGY_STATUS_LEFT_RE.test(plain) || AGY_STATUS_MODE_RE.test(plain) || AGY_STATUS_RIGHT_RE.test(plain);
}

/**
 * Whether `below` (the non-empty lines after a hint bar) holds at most Antigravity's own status row,
 * and optionally `ToolConfirmationModel`'s `Esc disabled during file edits...` note above it.
 * Anything else under the hint is later output (such as a shell prompt after Antigravity exited).
 */
function agyTailEndsScreen(below: string[], allowEscDisabled = false): boolean {
  let rest = below;
  if (allowEscDisabled && rest.length > 0) {
    if (AGY_ESC_DISABLED_RE.test(cleanLine(rest[0]!))) rest = rest.slice(1);
    else if (rest.length >= 2 && AGY_ESC_DISABLED_RE.test(normalizeText(`${cleanLine(rest[0]!)} ${cleanLine(rest[1]!)}`))) rest = rest.slice(2);
  }
  return rest.length === 0 || (rest.length === 1 && isAgyStatusRow(rest[0]!));
}

/**
 * Whether the key hint found at `hintIndex` ends the screen: under it Antigravity draws at most its
 * status row (and, on wrapped artifact-aware questions, a trailing `<key> Review` hint line).
 */
function agyHintEndsScreen(lines: string[], hintIndex: number, hint: RegExp, allowReviewTail = false): boolean {
  // a narrow pane wraps the hint: its rows are the fewest from hintIndex on that hold all of it
  let span = [1, 2, 3, 4].find((rows) => hint.test(lines.slice(hintIndex, hintIndex + rows).map(cleanLine).filter(Boolean).join(" "))) ?? 1;
  let below = lines.slice(hintIndex + span).filter((line) => cleanLine(line) !== "");
  if (allowReviewTail && below.length > 0 && AGY_REVIEW_TAIL_RE.test(cleanLine(below[0]!))) {
    span += 1;
    below = below.slice(1);
  }
  return agyTailEndsScreen(below);
}

/**
 * Combinations of joining wrapped hint rows with either a space (wrapped at a word boundary) or
 * nothing (hard-wrapped mid-word by a narrow terminal), bounded to at most 4 rows (<= 8 candidates).
 */
function joinWrapCandidates(parts: string[]): string[] {
  let results = [parts[0]!];
  for (let i = 1; i < parts.length; i += 1) {
    const part = parts[i]!;
    results = results.flatMap((prefix) => [`${prefix} ${part}`, `${prefix}${part}`]);
  }
  return results.map(normalizeText);
}

/**
 * Finds the last anchored hint (like `AGY_CONFIRM_HINT_RE` or `AGY_TRUST_HINT_RE`) that spans 1..4 contiguous
 * non-empty lines and ends the screen above at most `Esc disabled...` and Antigravity's status row.
 */
function findEndingHint(lines: string[], hint: RegExp, allowEscDisabled = false): { index: number; span: number; text: string } | null {
  for (let index = lines.length - 1; index >= Math.max(0, lines.length - 10); index -= 1) {
    if (!cleanLine(lines[index]!)) continue;
    let matchedSpan = 0;
    let matchedText = "";
    for (let rows = 1; rows <= 4 && index + rows <= lines.length; rows += 1) {
      if (rows > 1 && !cleanLine(lines[index + rows - 1]!)) break;
      const parts = lines.slice(index, index + rows).map(cleanLine).filter(Boolean);
      const match = joinWrapCandidates(parts).find((candidate) => hint.test(candidate));
      if (match !== undefined) {
        matchedSpan = rows;
        matchedText = match;
      }
    }
    if (matchedSpan === 0) continue;
    const below = lines.slice(index + matchedSpan).filter((line) => cleanLine(line) !== "");
    if (agyTailEndsScreen(below, allowEscDisabled)) return { index, span: matchedSpan, text: matchedText };
  }
  return null;
}

const AGY_QUESTION_RE = /^Question\s+(\d+)\/(\d+):\s*(.+)$/;
const AGY_ROW_RE = /^\s*([▸❯›>])?\s*(\d+)\.\s+(.+)$/;
const AGY_CURSOR_TEXT_RE = /^\s*([▸❯›>])\s+(.+)$/;
const AGY_WRITE_IN = "Write-in...";

/**
 * Whether `agy`'s inline `Write-in...` text input owns the keyboard (`Your answer:` over
 * `enter Submit · esc Back`). While open, arrows and Enter go to that text input rather than
 * the option rows, so no fallback menu card may guess keys into it.
 */
export function agyWriteInWaits(screen: string): boolean {
  return agyWriteInEditor(screen) !== null;
}

/**
 * Whether `agy`'s `ToolConfirmationModel` inline amend input (`tab Amend`, showing `> <text>` over
 * `enter Submit`) owns the keyboard. While open, arrows and Enter go to that input rather than the rows.
 */
export function agyAmendWaits(screen: string): boolean {
  const lines = screen.replace(ANSI_RE, "").split(/\r?\n/);
  const hint = findEndingHint(lines, AGY_AMEND_HINT_RE);
  if (!hint) return false;
  const before = lines.slice(Math.max(0, hint.index - 40), hint.index);
  const hasEditor = before.some((line) => /^\s*>\s*/.test(line) && !AGY_ROW_RE.test(line));
  const hasQuestion = before.some((_, at) => matchConfirmQuestion(before, at) !== null);
  return hasEditor && hasQuestion;
}

/**
 * The open `Write-in...` editor: its `Your answer:` label (the nearest above the hint, however many rows a long answer
 * wraps onto) and the text it holds, the rows under the label joined with their `> ` taken off.
 */
function agyWriteInEditor(screen: string): { lines: string[]; answerIndex: number; rows: string[] } | null {
  const lines = screen.replace(ANSI_RE, "").split(/\r?\n/);
  const shown = lines.map(cleanLine).filter(Boolean);
  if (!shown.slice(-8).some((_, at, tail) => AGY_WRITE_IN_HINT_RE.test(tail.slice(at, at + 3).join(" ")))) return null;
  const hintIndex = findLastIndex(lines, (_, index) => AGY_WRITE_IN_HINT_RE.test(wrapped(lines, index)));
  if (hintIndex < 0 || !agyHintEndsScreen(lines, hintIndex, AGY_WRITE_IN_HINT_RE)) return null;
  const answerIndex = findLastIndex(lines.slice(0, hintIndex), (line) => cleanLine(line) === "Your answer:");
  if (answerIndex < 0) return null;
  const rows = lines.slice(answerIndex + 1, hintIndex).map(cleanLine).filter(Boolean);
  if (rows.length === 0 || !rows[0]!.startsWith(">")) return null;
  return { lines, answerIndex, rows: [rows[0]!.replace(/^> ?/, ""), ...rows.slice(1)] };
}

/** Check both the native field and the question that owns it before changing or submitting it. */
export function agyCustomEditorMatches(screen: string, expected: ParsedPrompt, checked: ReadonlySet<number>, draft: AgyEditorDraft): boolean {
  if (expected.responder !== "agy-question" || expected.customMenuIndex === null) return false;
  const editor = agyWriteInEditor(screen);
  if (!editor) return false;
  if (draft === "saved") {
    const preview = expected.default_custom_text;
    if (!preview) return false;
    const value = normalizeText(editor.rows.join(" "));
    const clipped = preview.match(/^(.+?)(?:…|\.{3})$/);
    if (!editorRowsMatch(editor.rows, preview) && value !== preview && !(clipped && value.startsWith(clipped[1]!))) return false;
  } else if (!editorRowsMatch(editor.rows, draft.text)) return false;
  const { lines, answerIndex } = editor;
  const syntheticHint = [
    "↑/↓ Navigate",
    ...(expected.can_step_back ? ["← Back"] : []),
    ...(expected.can_step_next ? ["→ Next"] : []),
    ...(expected.multi_select ? ["space Toggle"] : []),
    "enter Write-in",
    "esc Skip",
  ].join(" · ");
  const restored = [...lines.slice(0, answerIndex), syntheticHint].join("\n");
  const parsed = parseAgyQuestion(restored);
  return agySameQuestion(parsed, expected)
    && parsed.selectedIndex === expected.customMenuIndex
    && parsed.checkedOptionIndices.length === checked.size
    && parsed.checkedOptionIndices.every((index) => checked.has(index));
}

export function parseAgyQuestion(screen: string): ParsedPrompt | null {
  const lines = screen.replace(ANSI_RE, "").split(/\r?\n/);
  const shown = lines.map(cleanLine).filter(Boolean);
  if (!shown.slice(-8).some((_, at, tail) => AGY_ASK_HINT_RE.test(tail.slice(at, at + 4).join(" ")))) return null;
  const hintIndex = findLastIndex(lines, (_, index) => AGY_ASK_HINT_RE.test(wrapped(lines, index, 4)));
  if (hintIndex < 0 || !agyHintEndsScreen(lines, hintIndex, AGY_ASK_HINT_RE, true)) return null;

  let headerIndex = -1;
  for (let index = hintIndex - 1; index >= Math.max(0, hintIndex - 64); index -= 1) {
    if (cleanLine(lines[index]!) === "Question" && SOLID_RULE_RE.test(cleanLine(lines[index + 1] ?? ""))) {
      headerIndex = index;
      break;
    }
  }
  if (headerIndex < 0) return null;

  let questionStart = headerIndex + 2;
  while (questionStart < hintIndex && !cleanLine(lines[questionStart]!)) questionStart += 1;
  const headerMatch = cleanLine(lines[questionStart] ?? "").match(AGY_QUESTION_RE);
  if (!headerMatch) return null;
  const n = Number.parseInt(headerMatch[1]!, 10);
  const total = Number.parseInt(headerMatch[2]!, 10);
  if (!Number.isInteger(n) || !Number.isInteger(total) || n < 1 || total < n) return null;

  let questionEnd = questionStart + 1;
  while (questionEnd < hintIndex) {
    const raw = lines[questionEnd]!.replace(ANSI_RE, "");
    const line = cleanLine(raw);
    if (!line || isDivider(raw) || AGY_ROW_RE.test(raw)) break;
    questionEnd += 1;
  }
  const width = screenWidth(lines);
  const question = joinWrapped(lines.slice(questionStart, questionEnd), width, /^Question\s+\d+\/\d+:\s*/);
  if (!question) return null;

  let optionsStart = questionEnd;
  while (optionsStart < hintIndex && !cleanLine(lines[optionsStart]!)) optionsStart += 1;
  const rows: { selected: boolean; box: boolean; checked: boolean; answered: boolean; rawLines: string[] }[] = [];
  let optionsEnd = optionsStart;
  for (; optionsEnd < hintIndex; optionsEnd += 1) {
    const raw = lines[optionsEnd]!.replace(ANSI_RE, "");
    const clean = cleanLine(raw);
    if (!clean) break;
    if (isDivider(raw)) return null;
    const match = raw.match(AGY_ROW_RE);
    if (match) {
      if (Number.parseInt(match[2]!, 10) !== rows.length + 1) return null;
      const rest = match[3]!.trim();
      const boxMatch = rest.match(/^\[([xX ])\]\s+(.*)$/);
      const checkMatch = boxMatch ? null : rest.match(/^✓\s+(.*)$/);
      const text = (boxMatch?.[2] ?? checkMatch?.[1] ?? rest).trim();
      if (!text) return null;
      rows.push({
        selected: Boolean(match[1]),
        box: Boolean(boxMatch),
        checked: boxMatch?.[1]?.toLowerCase() === "x",
        answered: Boolean(checkMatch),
        rawLines: [text],
      });
      continue;
    }
    if (rows.length === 0) return null;
    rows.at(-1)!.rawLines.push(clean);
  }
  if (lines.slice(optionsEnd, hintIndex).some((line) => cleanLine(line) !== "")) return null;

  const namedRows = rows.map((row) => ({ ...row, label: joinWrapped(row.rawLines, width) }));
  if (namedRows.length < 2 || namedRows.some((row) => !row.label) || namedRows.filter((row) => row.selected).length !== 1) return null;
  const writeIn = namedRows.at(-1)!;
  const choices = namedRows.slice(0, -1);
  const hint = wrapped(lines, hintIndex, 4);
  const multi = choices.every((row) => row.box);
  if (!multi && choices.some((row) => row.box)) return null;
  if (multi !== /\bspace\s+Toggle\b/i.test(hint)) return null;

  // Unanswered write-in reads "Write-in..."; a revisited question with a confirmed write-in renders "✓ <preview>"
  const writeInFresh = writeIn.label === AGY_WRITE_IN && !writeIn.box && !writeIn.answered;
  const writeInAnswered = !writeIn.box && writeIn.answered && (multi || !choices.some((row) => row.answered));
  if (!writeInFresh && !writeInAnswered) return null;

  const selectedIndex = namedRows.findIndex((row) => row.selected);
  const checked = choices.flatMap((row, index) => row.checked ? [index] : []);
  const answeredIndex = !multi ? choices.findIndex((row) => row.answered) : -1;
  const at = n - 1;
  const back = total > 1 && at > 0 && /←\s+Back\b/i.test(hint);
  const next = total > 1 && at < total - 1 && /→\s+Next\b/i.test(hint);
  const navigates = back || next;
  const title = total > 1 ? own("Question {n} of {total}", { n: String(n), total: String(total) }) : own("Question");

  const draft: PromptDraft = {
    kind: "question",
    title,
    question,
    body: null,
    options: choices.map((row) => ({ label: row.label, description: null })),
    multi_select: multi,
    ...(multi ? { checks_with_text: true as const } : {}),
    custom_option_index: choices.length,
    ...(writeInAnswered ? { default_custom_text: writeIn.label } : {}),
    ...(answeredIndex >= 0 ? { default_option_index: answeredIndex } : {}),
    ...(checked.length > 0 ? { default_option_indices: checked } : {}),
    ...(back ? { can_step_back: true } : {}),
    ...(next ? { can_step_next: true } : {}),
  };
  const stepsForAnswer = (text: string | null, picked: number[] = checked): AnswerStep[] => {
    const want = new Set(picked);
    const keys: string[] = [];
    let cursor = selectedIndex;
    for (const index of choices.keys()) {
      if (want.has(index) === checked.includes(index)) continue;
      keys.push(...navigationKeys(index - cursor), KEY.space);
      cursor = index;
    }
    if (text === null && !writeInAnswered) {
      // Enter on the write-in opens the field. Submit checks from an ordinary row.
      if (cursor === choices.length) keys.push(KEY.up);
      return keySteps([...keys, KEY.enter]);
    }
    const steps = keySteps([...keys, ...navigationKeys(choices.length - cursor), KEY.enter]);
    const replacement = (text ?? "").replace(/\s*\r?\n\s*/g, " ").trim();
    if (writeInAnswered && replacement === writeIn.label) {
      // The menu can abbreviate a long answer. Submit the full native field untouched.
      return [...steps, { keys: [KEY.enter], agyEditor: "saved" }];
    }
    if (writeInAnswered) steps.push({ keys: ["ctrl+e", "ctrl+u"], agyEditor: "saved" });
    if (replacement) steps.push({ text: replacement, agyEditor: { text: "" } });
    steps.push({ keys: [KEY.enter], agyEditor: { text: replacement } });
    return steps;
  };
  const internal: Parameters<typeof finishPrompt>[2] = {
    ...(navigates ? { nativeSteps: { identity: `agy:${total}`, index: at, count: total, next: KEY.right, previous: KEY.left } } : {}),
    responder: "agy-question",
    menuLabels: namedRows.map((row) => row.label),
    selectedIndex,
    checkedOptionIndices: checked,
    customMenuIndex: choices.length,
    rejectWithEscapeIndex: null,
    customSteps: stepsForAnswer,
    ...(multi ? { multiSteps: (picked: number[]) => stepsForAnswer(null, picked) } : {}),
  };
  const hashed = { can_step_back: undefined, can_step_next: undefined, default_option_index: undefined };
  const parsed = finishPrompt("agy", draft, internal, hashed);
  questionIds.set(parsed, finishPrompt("agy", draft, internal, { ...hashed, default_option_indices: undefined }).id);
  return parsed;
}

function matchConfirmQuestion(lines: string[], start: number): { end: number; question: string } | null {
  const first = cleanLine(lines[start] ?? "");
  if (!first || isDivider(first) || AGY_ROW_RE.test(lines[start] ?? "")) return null;
  if (AGY_CONFIRM_QUESTION_RE.test(first)) return { end: start + 1, question: first };
  const second = cleanLine(lines[start + 1] ?? "");
  if (!second || isDivider(second) || AGY_ROW_RE.test(lines[start + 1] ?? "")) return null;
  const joined = normalizeText(`${first} ${second}`);
  return AGY_CONFIRM_QUESTION_RE.test(joined) ? { end: start + 2, question: joined } : null;
}

/**
 * Antigravity CLI's `ToolConfirmationModel` (`third_party/jetski/cli/model/tool_confirmation.go`):
 *
 *   Run Command
 *   ────────────────────────────────────────
 *   Full command:
 *     git worktree add ...
 *
 *   Run this command?
 *
 *   > 1. Yes, run command
 *     2. Yes, and always allow in this conversation for commands that start with 'git worktree'
 *     3. No
 *
 *     ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command
 *   esc to cancel                                          Gemini 4 Neon · xhigh
 */
function parseAgyToolConfirmation(lines: string[]): ParsedPrompt | null {
  const hint = findEndingHint(lines, AGY_CONFIRM_HINT_RE, true);
  if (!hint) return null;

  let questionStart = -1;
  let questionEnd = -1;
  let question = "";
  for (let index = hint.index - 1; index >= Math.max(0, hint.index - 64); index -= 1) {
    const matched = matchConfirmQuestion(lines, index);
    if (matched && matched.end <= hint.index) {
      questionStart = index;
      questionEnd = matched.end;
      question = matched.question;
      break;
    }
  }
  if (questionStart < 0) return null;

  let optionsStart = questionEnd;
  const warningLines: string[] = [];
  while (optionsStart < hint.index) {
    const raw = lines[optionsStart]!.replace(ANSI_RE, "");
    const clean = cleanLine(raw);
    if (!clean) {
      optionsStart += 1;
      continue;
    }
    if (AGY_ROW_RE.test(raw)) break;
    if (isDivider(raw)) return null;
    // Sandbox bypass places its ⚠️ warning line between the question and option 1.
    if (warningLines.length >= 6) return null;
    if (warningLines.length === 0 && !/^(?:⚠️|⚠|Confirm the command\b)/u.test(clean)) return null;
    warningLines.push(clean);
    optionsStart += 1;
  }
  if (optionsStart >= hint.index) return null;

  const width = screenWidth(lines);
  const rows: { selected: boolean; rawLines: string[] }[] = [];
  let optionsEnd = optionsStart;
  for (; optionsEnd < hint.index; optionsEnd += 1) {
    const raw = lines[optionsEnd]!.replace(ANSI_RE, "");
    const clean = cleanLine(raw);
    if (!clean) break;
    if (AGY_AUTO_DEFAULT_HELPER_RE.test(clean)) break;
    if (isDivider(raw)) return null;
    const match = raw.match(AGY_ROW_RE);
    if (match) {
      if (Number.parseInt(match[2]!, 10) !== rows.length + 1) return null;
      const text = match[3]!.trim();
      if (!text || /^\[[ xX]\]\s/.test(text)) return null;
      rows.push({ selected: Boolean(match[1]), rawLines: [text] });
      continue;
    }
    if (rows.length === 0) return null;
    rows.at(-1)!.rawLines.push(clean);
  }

  // Between the options and the hint only blank lines and the Auto-mode helper note may stand.
  const trailing = lines.slice(optionsEnd, hint.index).map(cleanLine).filter(Boolean);
  if (trailing.length > 0 && !(AGY_AUTO_DEFAULT_HELPER_RE.test(trailing[0]!) && trailing.length <= 2)) return null;

  const namedRows = rows.map((row) => ({ ...row, label: joinWrapped(row.rawLines, width) }));
  if (namedRows.length < 2 || namedRows.some((row) => !row.label) || namedRows.filter((row) => row.selected).length !== 1) return null;

  let ruleIndex = -1;
  for (let index = questionStart - 1; index >= Math.max(0, questionStart - 80); index -= 1) {
    if (!SOLID_RULE_RE.test(cleanLine(lines[index]!))) continue;
    const above = lines[index - 1]?.replace(ANSI_RE, "") ?? "";
    const heading = cleanLine(above);
    if (heading && !/^\s/.test(above) && !isDivider(above) && !/^[+•●▸❯›>-]/.test(heading) && !/^\d+[\s│:]/.test(heading)) {
      ruleIndex = index;
      break;
    }
  }

  let title: CardWords;
  let previewRaw: string[];
  if (ruleIndex >= 1) {
    title = cleanLine(lines[ruleIndex - 1]!);
    previewRaw = lines.slice(ruleIndex + 1, questionStart);
  } else {
    title = own("Permission request");
    previewRaw = lines.slice(Math.max(0, questionStart - 24), questionStart);
  }
  const preview = previewRaw
    .map((line) => line.replace(ANSI_RE, "").trimEnd())
    .filter((line) => !AGY_AUTO_APPROVE_HINT_RE.test(cleanLine(line)));
  while (preview.length > 0 && !preview[0]!.trim()) preview.shift();
  while (preview.length > 0 && !preview.at(-1)!.trim()) preview.pop();

  const bodyParts = [preview.join("\n"), warningLines.join(" ")].filter(Boolean);
  const body = bodyParts.join("\n\n") || null;

  return finishPrompt("agy", {
    kind: "approval",
    title,
    question,
    body,
    options: namedRows.map((row) => ({ label: row.label, description: null })),
    multi_select: false,
    custom_option_index: null,
  }, {
    responder: "agy-approval",
    menuLabels: namedRows.map((row) => row.label),
    selectedIndex: namedRows.findIndex((row) => row.selected),
    checkedOptionIndices: [],
    customMenuIndex: null,
    rejectWithEscapeIndex: null,
  });
}

/**
 * Antigravity CLI's `WorkspaceTrustModel` (`third_party/jetski/cli/model/workspace_trust.go`):
 *
 *   Accessing workspace:
 *
 *   /home/user/project
 *
 *   Do you trust the contents of this project?
 *
 *   Antigravity CLI requires permission to read, edit, and execute files here.
 *
 *   > Yes, I trust this folder
 *     No, exit
 *
 *     ↑/↓ Navigate · enter Confirm
 */
function parseAgyWorkspaceTrust(lines: string[]): ParsedPrompt | null {
  const hint = findEndingHint(lines, AGY_TRUST_HINT_RE);
  if (!hint) return null;

  let end = hint.index - 1;
  while (end >= 0 && !cleanLine(lines[end]!)) end -= 1;
  if (end < 0) return null;
  let start = end;
  while (start > 0 && cleanLine(lines[start - 1]!) && !isDivider(lines[start - 1]!)) start -= 1;

  const width = screenWidth(lines);
  const rows: { selected: boolean; rawLines: string[] }[] = [];
  for (let index = start; index <= end; index += 1) {
    const raw = lines[index]!.replace(ANSI_RE, "");
    const clean = cleanLine(raw);
    if (!clean) continue;
    const cursor = raw.match(AGY_CURSOR_TEXT_RE);
    if (cursor) {
      if (NUMBERED_OPTION_RE.test(clean)) return null;
      rows.push({ selected: true, rawLines: [cursor[2]!.trim()] });
      continue;
    }
    if (NUMBERED_OPTION_RE.test(clean)) return null;
    const prev = rows.at(-1);
    const prevRaw = lines[index - 1]?.replace(ANSI_RE, "") ?? "";
    const wrappedContinuation = prev !== undefined
      && prevRaw.trimEnd().length + 1 + (clean.split(/\s+/)[0]?.length ?? 0) > width
      && prevRaw.trimEnd().length <= width;
    if (wrappedContinuation) {
      prev.rawLines.push(clean);
      continue;
    }
    rows.push({ selected: false, rawLines: [clean] });
  }
  const namedRows = rows.map((row) => ({ ...row, label: joinWrapped(row.rawLines, width) }));
  if (namedRows.length < 2 || namedRows.length > 4 || namedRows.some((row) => !row.label) || namedRows.filter((row) => row.selected).length !== 1) return null;

  // Verify the workspace trust question stands above the choices so unrelated pickers are not misread.
  const aboveStart = Math.max(0, start - 24);
  const aboveLines = lines.slice(aboveStart, start).map(cleanLine);
  let questionIndex = -1;
  let questionSpan = 1;
  for (let index = aboveLines.length - 1; index >= 0; index -= 1) {
    const one = aboveLines[index]!;
    if (!one) continue;
    if (one === AGY_TRUST_QUESTION) {
      questionIndex = index;
      questionSpan = 1;
      break;
    }
    const two = aboveLines[index + 1] ?? "";
    if (two && normalizeText(`${one} ${two}`) === AGY_TRUST_QUESTION) {
      questionIndex = index;
      questionSpan = 2;
      break;
    }
  }
  if (questionIndex < 0) return null;

  const accessIndex = findLastIndex(aboveLines.slice(0, questionIndex), (line) => line === "Accessing workspace:");
  const panelStart = accessIndex >= 0 ? accessIndex : 0;
  const title = accessIndex >= 0 ? "Accessing workspace" : AGY_TRUST_QUESTION;
  const bodyLines: string[] = [];
  for (let index = panelStart; index < aboveLines.length; index += 1) {
    if (index === accessIndex) continue;
    if (index >= questionIndex && index < questionIndex + questionSpan) continue;
    const line = aboveLines[index]!;
    if (line) bodyLines.push(line);
  }

  return finishPrompt("agy", {
    kind: "approval",
    title,
    question: AGY_TRUST_QUESTION,
    body: bodyLines.join("\n") || null,
    options: namedRows.map((row) => ({ label: row.label, description: null })),
    multi_select: false,
    custom_option_index: null,
  }, {
    responder: "agy-approval",
    menuLabels: namedRows.map((row) => row.label),
    selectedIndex: namedRows.findIndex((row) => row.selected),
    checkedOptionIndices: [],
    customMenuIndex: null,
    rejectWithEscapeIndex: null,
  });
}

export function parseAgyApproval(screen: string): ParsedPrompt | null {
  const lines = screen.replace(ANSI_RE, "").split(/\r?\n/);
  return parseAgyToolConfirmation(lines) ?? parseAgyWorkspaceTrust(lines);
}

export function agyApprovalTailIsActive(screen: string): boolean {
  const lines = screen.replace(ANSI_RE, "").split(/\r?\n/);
  return findEndingHint(lines, AGY_CONFIRM_HINT_RE, true) !== null
    || findEndingHint(lines, AGY_TRUST_HINT_RE) !== null;
}

const questionIds = new WeakMap<ParsedPrompt, string>();

export function agySameQuestion(shown: ParsedPrompt | null | undefined, expected: ParsedPrompt): shown is ParsedPrompt {
  const id = shown ? questionIds.get(shown) : undefined;
  return id !== undefined && id === questionIds.get(expected);
}

export const readers: readonly DialogReader[] = [
  {
    id: "agy-question",
    agents: ["agy"],
    priority: 10,
    reread: "none",
    list: "none",
    parse(screen) {
      return parseAgyQuestion(screen);
    },
  },
  {
    id: "agy-approval",
    agents: ["agy"],
    priority: 20,
    reread: "none",
    list: "none",
    parse(screen) {
      return parseAgyApproval(screen);
    },
  },
];
