import { useEffect, useState } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";
import styles from "./markdown-preview.css?inline";

const formattedPreviewBytes = 1024 * 1024;

function formattedBody(markdown: string, entry: URL, root: URL) {
  const body = DOMPurify.sanitize(marked.parse(markdown, { async: false, breaks: false }), {
    RETURN_DOM: true,
    ALLOWED_TAGS: ["p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "a", "img",
      "strong", "em", "del", "code", "pre", "blockquote", "ul", "ol", "li", "table",
      "thead", "tbody", "tr", "th", "td", "details", "summary", "sub", "sup", "kbd", "input"],
    ALLOWED_ATTR: ["href", "src", "alt", "title", "id", "start", "type", "checked", "disabled"],
  });
  if (!(body instanceof HTMLElement)) return sourceBody(markdown);
  for (const input of body.querySelectorAll("input")) {
    input.replaceWith(input.type === "checkbox" ? (input.checked ? "☑" : "☐") : "");
  }
  // srcdoc has the library page's base URL. Resolve bundled files against the
  // selected revision, and only let that revision supply embedded images.
  for (const element of body.querySelectorAll("img[src], a[href]")) {
    const image = element.tagName === "IMG";
    const attr = image ? "src" : "href";
    const value = element.getAttribute(attr)!;
    if (!image && value.startsWith("#")) continue;
    const target = URL.parse(value, entry);
    if (target && (target.href.startsWith(root.href) ||
        (!image && /^(https?:|mailto:)$/.test(target.protocol)))) {
      element.setAttribute(attr, target.href);
    } else {
      element.removeAttribute(attr);
    }
  }
  return body.innerHTML;
}

function sourceBody(markdown: string) {
  const pre = document.createElement("pre");
  pre.className = "source";
  pre.textContent = markdown;
  return pre.outerHTML;
}

export function MarkdownPreview({ url, base, title }: { url: string; base: string; title: string }) {
  const [html, setHtml] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error("Markdown unavailable");
      const blob = await response.blob();
      const markdown = await blob.text();
      if (controller.signal.aborted) return;
      // Keep large files readable without parsing megabytes of markup on the UI thread.
      const root = new URL(base, location.href);
      const body = blob.size > formattedPreviewBytes
        ? sourceBody(markdown)
        : formattedBody(markdown, new URL(url, location.href), root);
      setHtml(`<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${root.href}; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
        <style>${styles}</style><main>${body}</main>`);
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [url, base]);
  if (failed) return <p role="alert">Couldn’t load the Markdown preview. Reopen the artifact or download the file.</p>;
  if (!html) return <p role="status">Loading Markdown…</p>;
  return <iframe className="artifact-page" title={`${title} preview`} sandbox="" srcDoc={html} />;
}
