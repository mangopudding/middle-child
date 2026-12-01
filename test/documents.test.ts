import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectKind, extractDocumentText, stripHtml } from "../src/documents.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

describe("detectKind", () => {
  it("trusts PDF magic bytes over a generic content type", () => {
    expect(detectKind(Buffer.from("%PDF-1.7"), "application/octet-stream")).toBe("pdf");
  });
  it("recognises docx by content type, name, or ZIP signature", () => {
    expect(detectKind(Buffer.from("x"), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("docx");
    expect(detectKind(Buffer.from("x"), "application/octet-stream", "CV.DOCX")).toBe("docx");
    expect(detectKind(Buffer.from("PK\u0003\u0004"), "application/octet-stream")).toBe("docx");
  });
  it("does not treat spreadsheets or zips as docx", () => {
    expect(detectKind(Buffer.from("PK\u0003\u0004"), "application/octet-stream", "data.xlsx")).toBe("other");
  });
  it("recognises text-like files", () => {
    expect(detectKind(Buffer.from("hi"), "text/plain")).toBe("text");
    expect(detectKind(Buffer.from("{}"), "application/json")).toBe("text");
    expect(detectKind(Buffer.from("a"), "application/octet-stream", "notes.md")).toBe("text");
  });
  it("returns other for images", () => {
    expect(detectKind(Buffer.from([0x89, 0x50]), "image/png", "x.png")).toBe("other");
  });
});

describe("stripHtml", () => {
  it("removes tags, scripts and styles, keeps line breaks and decodes entities", () => {
    const html = "<style>p{}</style><h1>Jane</h1><p>A&nbsp;&amp;&nbsp;B&lt;C&gt;</p><script>x()</script>line<br>two";
    expect(stripHtml(html)).toBe("Jane\nA & B<C>\nline\ntwo");
  });
  it("decodes &amp; last so escaped entities stay literal", () => {
    expect(stripHtml("&amp;lt;")).toBe("&lt;");
  });
});

describe("extractDocumentText", () => {
  it("extracts text from a PDF", async () => {
    const r = await extractDocumentText(fixture("sample-resume.pdf"), "application/pdf", "cv.pdf", 10_000);
    expect(r.text).toContain("Jane Test");
    expect(r.text).toContain("TypeScript");
    expect(r).toMatchObject({ contentType: "application/pdf", filename: "cv.pdf", truncated: false });
    expect(r.sizeBytes).toBeGreaterThan(0);
  });

  it("extracts text from a .docx", async () => {
    const r = await extractDocumentText(fixture("sample-resume.docx"), "application/octet-stream", "cv.docx", 10_000);
    expect(r.text).toBe("Sam Example\n\nStaff Data Engineer. Skills: Python, dbt.");
  });

  it("strips HTML by content type or file name", async () => {
    const html = Buffer.from("<p>Hello</p><p>World</p>");
    expect((await extractDocumentText(html, "text/html", undefined, 100)).text).toBe("Hello\nWorld");
    expect((await extractDocumentText(html, "text/plain", "x.html", 100)).text).toBe("Hello\nWorld");
  });

  it("normalises whitespace and truncates to maxChars", async () => {
    const r = await extractDocumentText(Buffer.from("a   \n\n\n\n\nb" + "c".repeat(50)), "text/plain", undefined, 10);
    expect(r.text).toBe("a\n\nbcccccc");
    expect(r.truncated).toBe(true);
  });

  it("explains unsupported types instead of failing", async () => {
    const r = await extractDocumentText(Buffer.from([1, 2, 3]), "image/png", "x.png", 100);
    expect(r.text).toBeUndefined();
    expect(r.note).toMatch(/No text extractor.*image\/png/);
  });

  it("reports empty documents", async () => {
    const r = await extractDocumentText(Buffer.from("   \n  "), "text/plain", undefined, 100);
    expect(r.note).toMatch(/no extractable text/);
  });

  it("reports corrupt files as a note", async () => {
    const r = await extractDocumentText(Buffer.from("%PDF-1.4 not really a pdf"), "application/pdf", undefined, 100);
    expect(r.note).toMatch(/^Text extraction failed/);
  });
});
