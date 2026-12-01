/**
 * Turns downloaded Lever documents (resumes, attached files, offer letters) into plain text that
 * the model can read.
 *
 * Supported: PDF (via `unpdf`), Word `.docx` (via `mammoth`), and text-like formats (plain text,
 * HTML, Markdown, CSV, JSON, XML, RTF). Anything else is reported with a note rather than an error,
 * so a tool call on an image or spreadsheet still succeeds and explains why there is no text.
 *
 * @module documents
 */
import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";

/** Result of {@link extractDocumentText}. Exactly one of `text` or `note` is normally set. */
export interface ExtractedDocument {
  contentType: string;
  filename?: string;
  /** Size of the downloaded file in bytes. */
  sizeBytes: number;
  /** Extracted text, whitespace-normalised and cut to `maxChars`. */
  text?: string;
  /** True when `text` was cut to `maxChars`. */
  truncated?: boolean;
  /** Why no text was returned (unsupported type, extraction failure, image-only PDF). */
  note?: string;
}

/** Extractor families {@link detectKind} can choose. */
export type DocumentKind = "pdf" | "docx" | "text" | "other";

/**
 * Decide how to read a file, trusting the bytes first and headers second.
 *
 * Lever sometimes serves files as `application/octet-stream`, so the PDF magic number (`%PDF-`)
 * and the ZIP signature of `.docx` files (`PK`) are checked before the content type and name.
 */
export function detectKind(bytes: Buffer, contentType: string, filename?: string): DocumentKind {
  const name = (filename ?? "").toLowerCase();
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-" || /pdf/i.test(contentType)) return "pdf";
  if (/officedocument\.wordprocessingml/i.test(contentType) || name.endsWith(".docx")) return "docx";
  // .docx is a zip; sniff when the server sends a generic content type
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && !/\.(xlsx|pptx|zip)$/.test(name)) return "docx";
  if (/^text\/|json|xml|rtf/i.test(contentType) || /\.(txt|md|html?|rtf|csv)$/.test(name)) return "text";
  return "other";
}

/**
 * Reduce HTML to readable text: drop scripts and styles, turn block ends into line breaks,
 * remove tags, and decode the common entities.
 */
export function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

/**
 * Extract readable text from a document.
 *
 * Never throws: extraction failures and unsupported types come back as `note`.
 *
 * @param bytes - The file contents.
 * @param contentType - The `Content-Type` the server sent.
 * @param filename - The server-provided file name, if any (used as a type hint).
 * @param maxChars - Maximum characters of text to return.
 */
export async function extractDocumentText(
  bytes: Buffer,
  contentType: string,
  filename: string | undefined,
  maxChars: number,
): Promise<ExtractedDocument> {
  const base: ExtractedDocument = { contentType, filename, sizeBytes: bytes.length };
  const kind = detectKind(bytes, contentType, filename);
  let text: string;
  try {
    if (kind === "pdf") {
      const pdf = await getDocumentProxy(new Uint8Array(bytes));
      const r = await extractText(pdf, { mergePages: true });
      text = Array.isArray(r.text) ? r.text.join("\n\n") : r.text;
    } else if (kind === "docx") {
      text = (await mammoth.extractRawText({ buffer: bytes })).value;
    } else if (kind === "text") {
      const raw = bytes.toString("utf8");
      text = /html/i.test(contentType) || /\.html?$/i.test(filename ?? "") ? stripHtml(raw) : raw;
    } else {
      return { ...base, note: `No text extractor for this file type (${contentType}).` };
    }
  } catch (err) {
    return { ...base, note: `Text extraction failed: ${(err as Error).message}` };
  }
  text = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) return { ...base, note: "Document contained no extractable text (possibly a scanned image)." };
  const truncated = text.length > maxChars;
  return { ...base, text: truncated ? text.slice(0, maxChars) : text, truncated };
}
