import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { answerKeys, parseInteractivePrompt } from "../prompt.ts";
import { finishPrompt, publicPrompt } from "./shared.ts";
import { agyAmendWaits, agyWriteInWaits, parseAgyQuestion } from "./agy.ts";

// Antigravity 1.5.6's ask_question, one question asked alone, as it drew it at 120 columns: its hint names Enter "Select"
const screen = readFileSync(new URL("../fixtures/agy-1.5.6-ask.txt", import.meta.url), "utf8");
const trust = readFileSync(new URL("../fixtures/agy-1.5.6-trust.txt", import.meta.url), "utf8");

test("reads Antigravity 1.5.6's single question, whose hint names Enter Select", () => {
  const prompt = parseInteractivePrompt("agy", screen)!;
  expect(prompt.question).toBe("Which file would you like to create?");
  expect(prompt.options.map((option) => option.label)).toEqual(["(Recommended) hello.txt", "bye.txt"]);
  expect(prompt.custom_option_index).toBe(2);
  expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
});

// A question Antigravity left on the screen when it exited, a shell's prompt under it: its keys would go to the shell
test.each(["agy-1.5.6-ask", "agy-1.5.6-ask-multi"])("reads no question once other output stands under %s's key hint", (name) => {
  const recorded = readFileSync(new URL(`../fixtures/${name}.txt`, import.meta.url), "utf8");
  expect(parseInteractivePrompt("agy", recorded)).not.toBeNull();
  expect(parseInteractivePrompt("agy", `${recorded.replace(/\s+$/, "")}\nuser@host:~$ echo pending\n`)).toBeNull();
  expect(parseInteractivePrompt("agy", `${recorded.replace(/\s+$/, "")}\nuser@host:~$ echo 'Gemini 4 Neon · xhigh'\n`)).toBeNull();
  // Antigravity's own status row is the one row its screens keep there
  expect(recorded.replace(/\s+$/, "").split("\n").at(-1)).toMatch(/^esc to cancel\b/);
});

test.each([
  "auto · esc to cancel                                                       Gemini 4 Neon · xhigh",
  "plan · esc to cancel                                                       Gemini 4 Neon · xhigh",
  "accept-edits · esc to cancel                                               Gemini 4 Neon · xhigh",
  "best-of-n · esc to cancel                                                  Gemini 4 Neon · xhigh",
  "-- INSERT -- auto · esc to cancel                                          Gemini 4 Neon · xhigh",
  "  ? for shortcuts                                                          Gemini 4 Neon · xhigh",
  "  Hold Shift (or Alt) to select text                                       Gemini 4 Neon · xhigh",
  "      Gemini 4 Neon · xhigh",
  "Gemini 4 Neon · xhigh",
])("reads Antigravity questions over mode-prefixed or narrow status row (%s)", (statusRow) => {
  const withStatus = screen.replace(/^esc to cancel.*$/m, statusRow);
  const prompt = parseInteractivePrompt("agy", withStatus)!;
  expect(prompt).not.toBeNull();
  expect(prompt.kind).toBe("question");
  expect(prompt.options.map((option) => option.label)).toEqual(["(Recommended) hello.txt", "bye.txt"]);
});

test("reads Antigravity questions when an artifact review hint wraps onto its own line", () => {
  const withArtifactHint = screen.replace(
    "  ↑/↓ Navigate · enter Select · esc Skip",
    "  ↑/↓ Navigate · enter Select · esc Skip ·\n  alt+r Review",
  );
  const prompt = parseInteractivePrompt("agy", withArtifactHint)!;
  expect(prompt).not.toBeNull();
  expect(prompt.options.map((option) => option.label)).toEqual(["(Recommended) hello.txt", "bye.txt"]);
});

test("reads a revisited multi-question prompt with a confirmed write-in preview", () => {
  const revisited = [
    "Question",
    "────────────────────────────────────────────────────────────────────────",
    "",
    "Question 1/2: Which test runner should we use?",
    "",
    "> 1. Bun test",
    "  2. Vitest",
    "  3. ✓ Custom Jest runner",
    "",
    "  ↑/↓ Navigate · → Next · enter Select · esc Skip",
    "auto · esc to cancel                               Gemini 4 Neon · xhigh",
  ].join("\n");
  const prompt = parseInteractivePrompt("agy", revisited)!;
  expect(prompt).not.toBeNull();
  expect(prompt.title).toBe("Question 1 of 2");
  expect(prompt.options.map((option) => option.label)).toEqual(["Bun test", "Vitest"]);
  expect(prompt.custom_option_index).toBe(2);
  expect(prompt.default_custom_text).toBe("Custom Jest runner");
  expect(prompt.can_step_next).toBe(true);
});

test("takes the write-in field for open only while it ends the screen", () => {
  const editor = "Question 1/1: Which environment?\n\n  1. Staging\n▸ 2. Write-in...\n\n  Your answer:\n  > \n\nenter Submit · esc Back\n";
  expect(agyWriteInWaits(editor)).toBe(true);
  expect(agyWriteInWaits(`${editor}user@host:~$ echo pending\n`)).toBe(false);
});

test("reads the folder-trust picker as an approval rather than a question", () => {
  expect(parseAgyQuestion(trust)).toBeNull();
  const prompt = parseInteractivePrompt("agy", trust)!;
  expect(prompt).not.toBeNull();
  expect(prompt.kind).toBe("approval");
  expect(prompt.title).toBe("Accessing workspace");
  expect(prompt.question).toBe("Do you trust the contents of this project?");
  expect(prompt.body).toContain("/home/user/scratch/agy");
  expect(prompt.options.map((option) => option.label)).toEqual(["Yes, I trust this folder", "No, exit"]);
  expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
  expect(answerKeys(prompt, { option_index: 1 })).toEqual([{ keys: ["down"] }, { keys: ["enter"] }]);
  // Changing the workspace path changes the card identity.
  expect(parseInteractivePrompt("agy", trust.replace("/home/user/scratch/agy", "/home/user/prod"))!.id).not.toBe(prompt.id);
  // Stale trust screen with a shell prompt underneath is refused.
  expect(parseInteractivePrompt("agy", `${trust.replace(/\s+$/, "")}\nuser@host:~$ ls\n`)).toBeNull();
});

test("ticks rows and types a write-in in one answer on Antigravity 1.5.6's multiple choice", () => {
  const prompt = parseInteractivePrompt("agy", readFileSync(new URL("../fixtures/agy-1.5.6-ask-multi.txt", import.meta.url), "utf8"))!;
  expect(prompt.multi_select).toBe(true);
  expect(prompt.checks_with_text).toBe(true);
  expect(prompt.options.map((option) => option.label)).toEqual(["(Recommended) Desktop", "Mobile", "Web"]);
  // Mobile ticked, then down to Write-in..., Enter opens its field, the text, Enter submits (sent to Antigravity 1.5.6: it answered "Mobile, TV")
  expect(answerKeys(prompt, { option_indices: [1], custom_text: "TV" })).toEqual([...["down", "space", "down", "down", "enter"].map((key) => ({ keys: [key] })), { text: "TV", agyEditor: { text: "" } }, { keys: ["enter"], agyEditor: { text: "TV" } }]);
});

test("gives a multiple choice a new card when its ticks change in the terminal", () => {
  const multi = readFileSync(new URL("../fixtures/agy-1.5.6-ask-multi.txt", import.meta.url), "utf8");
  const desktop = parseInteractivePrompt("agy", multi.replace("[ ] (Recommended) Desktop", "[x] (Recommended) Desktop"))!;
  const mobile = parseInteractivePrompt("agy", multi.replace("[ ] Mobile", "[x] Mobile"))!;
  expect(desktop.default_option_indices).toEqual([0]);
  expect(mobile.default_option_indices).toEqual([1]);
  // a card already shown with the first ticks would otherwise stay, and its answer would undo the terminal's
  expect(mobile.id).not.toBe(desktop.id);
});

test("refuses ticks with typed text for a card whose own steps cannot take both", () => {
  const parsed = finishPrompt("pi", { kind: "question", title: "Question", question: "Which?", body: null, options: [{ label: "A", description: null }, { label: "B", description: null }], multi_select: true, checks_with_text: true, custom_option_index: 2 },
    { responder: "pi-ask-question", menuLabels: ["A", "B", "Other"], selectedIndex: 0, checkedOptionIndices: [], customMenuIndex: 2, rejectWithEscapeIndex: null });
  expect(() => answerKeys(publicPrompt(parsed), { option_indices: [0], custom_text: "C" })).toThrow("This prompt does not take ticks and typed text together.");
});

describe("Antigravity tool confirmation approvals", () => {
  const commandApproval = [
    "Run Command",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "Full command:",
    "  git worktree add -b fix/agy-question-popups .worktrees/fix-agy-question-popups main",
    "",
    "Run this command?",
    "",
    "> 1. Yes, run command",
    "  2. Yes, and always allow in this conversation for commands that start with 'git worktree'",
    "  3. No",
    "",
    "  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command",
    "esc to cancel                                                                  Gemini 4 Neon · xhigh",
  ].join("\n");

  const sandboxBypassApproval = [
    "Run Command",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "Full command:",
    "  git worktree add -b fix/agy-question-popups .worktrees/fix-agy-question-popups main",
    "",
    "🔓 Allow sandbox bypass for command execution?",
    "⚠️ Confirm the command is safe to run outside of the sandbox with full access to your system.",
    "",
    "> 1. Yes, run command",
    "  2. Yes, and always allow in this conversation for commands that start with 'git worktree'",
    "  3. No",
    "",
    "  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command",
    "auto · esc to cancel                                                           Gemini 4 Neon · xhigh",
  ].join("\n");

  const fileEditApproval = [
    "Edit File",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "  src/app.ts",
    "  - const a = 1;",
    "  + const a = 2;",
    "",
    "  shift+tab to auto-approve file edits",
    "Accept this file edit?",
    "",
    "> 1. Yes, accept this change",
    "  2. Yes, and use Auto mode until you exit (auto-approve edits and safe commands)",
    "  3. No, reject this change",
    "",
    "  ↑/↓ Navigate · tab Amend · f full diff",
    "Esc disabled during file edits — press 1 to accept or 2 to reject.",
    "esc to cancel                                                                  Gemini 4 Neon · xhigh",
  ].join("\n");

  test("reads command approval options and invalidates when the command changes", () => {
    const prompt = parseInteractivePrompt("agy", commandApproval)!;
    expect(prompt).not.toBeNull();
    expect(prompt.kind).toBe("approval");
    expect(prompt.title).toBe("Run Command");
    expect(prompt.question).toBe("Run this command?");
    expect(prompt.body).toContain("git worktree add");
    expect(prompt.options.map((option) => option.label)).toEqual([
      "Yes, run command",
      "Yes, and always allow in this conversation for commands that start with 'git worktree'",
      "No",
    ]);
    expect(answerKeys(prompt, { option_index: 0 })).toEqual([{ keys: ["enter"] }]);
    expect(answerKeys(prompt, { option_index: 2 })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] }]);
    // Different command produces a different card identity.
    const different = commandApproval.replace("git worktree add -b fix/agy-question-popups .worktrees/fix-agy-question-popups main", "rm -rf /tmp/prod");
    expect(parseInteractivePrompt("agy", different)!.id).not.toBe(prompt.id);
  });

  test("reads sandbox bypass approval with its warning in the card body", () => {
    const prompt = parseInteractivePrompt("agy", sandboxBypassApproval)!;
    expect(prompt).not.toBeNull();
    expect(prompt.kind).toBe("approval");
    expect(prompt.question).toBe("🔓 Allow sandbox bypass for command execution?");
    expect(prompt.body).toContain("⚠️ Confirm the command is safe to run outside of the sandbox");
    expect(prompt.options.map((option) => option.label)).toEqual([
      "Yes, run command",
      "Yes, and always allow in this conversation for commands that start with 'git worktree'",
      "No",
    ]);
  });

  test("reads file edit approval and keeps the same id when Auto mode helper appears on cursor move", () => {
    const first = parseInteractivePrompt("agy", fileEditApproval)!;
    expect(first).not.toBeNull();
    expect(first.kind).toBe("approval");
    expect(first.title).toBe("Edit File");
    expect(first.question).toBe("Accept this file edit?");
    expect(first.body).not.toContain("shift+tab to auto-approve");
    expect(first.options.map((option) => option.label)).toEqual([
      "Yes, accept this change",
      "Yes, and use Auto mode until you exit (auto-approve edits and safe commands)",
      "No, reject this change",
    ]);
    // Moving cursor to option 2 reveals the Auto-mode default helper line; card id must stay stable.
    const onAuto = fileEditApproval
      .replace("> 1. Yes, accept this change", "  1. Yes, accept this change")
      .replace("  2. Yes, and use Auto mode", "> 2. Yes, and use Auto mode")
      .replace(
        "  3. No, reject this change\n\n  ↑/↓ Navigate",
        "  3. No, reject this change\n\n  To make Auto the default, use /config → Agent Mode\n\n  ↑/↓ Navigate",
      );
    const second = parseInteractivePrompt("agy", onAuto)!;
    expect(second).not.toBeNull();
    expect(second.id).toBe(first.id);
    expect(answerKeys(second, { option_index: 1 })).toEqual([{ keys: ["enter"] }]);
    // Reject always uses navigation + Enter rather than Esc (Esc is disabled during file edits).
    expect(answerKeys(first, { option_index: 2 })).toEqual([{ keys: ["down"] }, { keys: ["down"] }, { keys: ["enter"] }]);
  });

  test.each([
    ["Allow access to this file?", ["Yes, allow access", "No, deny access"], "  ↑/↓ Navigate"],
    ["Allow creation of this file?", ["Yes, allow creation", "No, deny creation"], "  ↑/↓ Navigate · f full diff"],
    ["Allow access to this URL?", ["Yes, allow access", "No, deny access"], "  ↑/↓ Navigate · tab Amend"],
    ["Allow calling this tool?", ["Yes, allow tool call", "No, deny tool call"], "  ↑/↓ Navigate · tab Amend · alt+r Review"],
    ["Allow administrator elevation?", ["Yes, elevate", "No"], "  ↑/↓ Navigate · tab Amend"],
    ["Grant requested permission?", ["Yes, grant permission", "No, deny permission"], "  ↑/↓ Navigate · tab Amend"],
    ["Do you want to proceed?", ["Yes, proceed", "No, cancel"], "  ↑/↓ Navigate · tab Amend"],
  ])("reads %s confirmation prompts", (question, options, hint) => {
    const dialog = [
      "Tool Permission",
      "────────────────────────────────────────────────────────────",
      "Requesting permission for:",
      "  /etc/hosts",
      "",
      question,
      "",
      `▸ 1. ${options[0]}`,
      `  2. ${options[1]}`,
      "",
      hint,
      "plan · esc to cancel                      Gemini 4 Neon · xhigh",
    ].join("\n");
    const prompt = parseInteractivePrompt("agy", dialog)!;
    expect(prompt).not.toBeNull();
    expect(prompt.kind).toBe("approval");
    expect(prompt.question).toBe(question);
    expect(prompt.options.map((option) => option.label)).toEqual(options);
  });

  test("handles narrow-pane wrapping of confirmation question, options, and hint", () => {
    const narrow = [
      "Run Command",
      "────────────────────────────────────────",
      "Full command:",
      "  git push origin main",
      "",
      "🔓 Allow sandbox bypass for command",
      "execution?",
      "⚠️ Confirm the command is safe to run",
      "outside the sandbox.",
      "",
      "> 1. Yes, run command",
      "  2. Yes, and always allow in this",
      "     conversation for commands that",
      "     start with 'git push'",
      "  3. No",
      "",
      "  ↑/↓ Navigate · tab Amend · ctrl+g",
      "  edit/expa",
      "  nd command",
      "        Gemini 4 Neon · xhigh",
    ].join("\n");
    const prompt = parseInteractivePrompt("agy", narrow)!;
    expect(prompt).not.toBeNull();
    expect(prompt.question).toBe("🔓 Allow sandbox bypass for command execution?");
    expect(prompt.options.map((option) => option.label)).toEqual([
      "Yes, run command",
      "Yes, and always allow in this conversation for commands that start with 'git push'",
      "No",
    ]);
  });

  test("refuses stale confirmations under later shell output and ignores non-confirmation menus", () => {
    expect(parseInteractivePrompt("agy", `${commandApproval}\nuser@host:~$ echo pending\n`)).toBeNull();
    const modelPicker = [
      "Select Model",
      "────────────────────────────────────────",
      "",
      "Choose a model:",
      "",
      "> 1. Gemini 4 Neon",
      "  2. Gemini 3.8 Flash",
      "",
      "  ↑/↓ Navigate",
      "                                          Gemini 4 Neon · xhigh",
    ].join("\n");
    expect(parseInteractivePrompt("agy", modelPicker)).toBeNull();
  });

  test("guards the inline tab-Amend editor only while it ends the screen", () => {
    const amending = [
      "Run Command",
      "────────────────────────────────────────",
      "Full command:",
      "  git status",
      "",
      "Run this command?",
      "",
      "  1. Yes, run command",
      "> 2. No, and tell Antigravity CLI what to do differently",
      "  > use git diff instead",
      "",
      "  enter Submit",
      "esc to cancel                Gemini 4 Neon · xhigh",
    ].join("\n");
    expect(parseInteractivePrompt("agy", amending)).toBeNull();
    expect(agyAmendWaits(amending)).toBe(true);
    expect(agyAmendWaits(`${amending}\nuser@host:~$ echo pending\n`)).toBe(false);
  });
});
