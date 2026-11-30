import DOMPurify from "dompurify";
import { marked } from "marked";
import TurndownService from "turndown";

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
  emDelimiter: "*",
  strongDelimiter: "**",
});

// Preserve TipTap task list items cleanly as GFM checkboxes
turndown.addRule("tiptapTaskItem", {
  filter: (node) =>
    node.nodeName === "LI" &&
    (node as HTMLElement).getAttribute("data-type") === "taskItem",
  replacement: (content, node) => {
    const checked =
      (node as HTMLElement).getAttribute("data-checked") === "true";
    const text = content.trim().replace(/\n+/g, "\n  ");
    return `- [${checked ? "x" : " "}] ${text}\n`;
  },
});

turndown.addRule("checkboxInput", {
  filter: (node) =>
    node.nodeName === "INPUT" &&
    (node as HTMLInputElement).getAttribute("type") === "checkbox",
  replacement: (_content, node) => {
    const checked = (node as HTMLInputElement).hasAttribute("checked");
    return checked ? "[x] " : "[ ] ";
  },
});

turndown.addRule("strikethrough", {
  filter: ["del", "s"],
  replacement: (content) => `~~${content}~~`,
});

marked.setOptions({
  gfm: true,
  breaks: true,
});

export function htmlToMarkdown(html: string): string {
  if (!html.trim()) return "";
  return turndown.turndown(html).trim();
}

export function markdownToHtml(md: string): string {
  if (!md.trim()) return "";
  const raw = marked.parse(md, { async: false }) as string;
  // Convert GFM checkbox list items into TipTap-compatible taskList/taskItem markup
  const withTasks = raw
    .replace(
      /<ul>\s*((?:<li>\s*<input[^>]*type="checkbox"[^>]*>[\s\S]*?<\/li>\s*)+)<\/ul>/gi,
      (_match, inner: string) => {
        const items = inner.replace(
          /<li>\s*<input([^>]*)type="checkbox"([^>]*)>\s*([\s\S]*?)<\/li>/gi,
          (_li, a: string, b: string, text: string) => {
            const checked = /\bchecked\b/i.test(`${a} ${b}`);
            return `<li data-type="taskItem" data-checked="${checked}"><p>${text.trim()}</p></li>`;
          },
        );
        return `<ul data-type="taskList">${items}</ul>`;
      },
    );
  if (typeof DOMPurify?.sanitize === "function") {
    return DOMPurify.sanitize(withTasks, {
      ADD_ATTR: ["data-type", "data-checked", "data-attachment-id", "target"],
    });
  }
  // Fallback for non-DOM test environments (backend always runs ammonia sanitization too).
  return withTasks
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
}
