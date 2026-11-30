import { expect, test } from "bun:test";
import { htmlToMarkdown, markdownToHtml } from "./markdown";

test("converts TipTap HTML with headings, formatting, and task lists to Markdown", () => {
  const html =
    '<h1>Title</h1><p>Hello <strong>world</strong> and <em>notes</em>.</p><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Done</p></li><li data-type="taskItem" data-checked="false"><p>Todo</p></li></ul>';
  const md = htmlToMarkdown(html);
  expect(md).toContain("# Title");
  expect(md).toContain("**world**");
  expect(md).toContain("*notes*");
  expect(md).toContain("- [x] Done");
  expect(md).toContain("- [ ] Todo");
});

test("converts Markdown back to sanitized HTML with TipTap task items", () => {
  const md = "# Heading\n\n- [x] Ship notes\n- [ ] Test\n\n<script>alert(1)</script>";
  const html = markdownToHtml(md);
  expect(html).toContain("<h1>Heading</h1>");
  expect(html).toContain('data-type="taskList"');
  expect(html).toContain('data-checked="true"');
  expect(html).not.toContain("<script>");
});
