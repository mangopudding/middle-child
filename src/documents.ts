/** Turn downloaded Lever documents (resumes, files, offers) into plain text for the model. */
import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";

export interface ExtractedDocument {
  contentType: string;
  filename?: string;
  sizeBytes: number;
  text?: string;
  truncated?: boolean;
  note?: string;
}

export async function extractDocumentText(
  bytes: Buffer,
  contentType: string,
  filename: string | undefined,
  maxChars: number,
): Promise<ExtractedDocument> {
  const base: ExtractedDocument = { contentType, filename, sizeBytes: bytes.length };
  const kind = detectKind(bytes, contentType, filename);
  let text: string | undefined;
  try {
    if (kind === "pdf") {
      const pdf = await getDocumentProxy(new Uint8Array(bytes));
      const r = await extractText(pdf, { mergePages: true });
      text = Array.isArray(r.text) ? r.text.join("\n\n") : r.text;
    } else if (kind === "docx") {
      text = (await mammoth.extractRawText({ buffer: bytes })).value;
    } else if (kind === "text") {
      text = bytes.toString("utf8");
      if (/html/i.test(contentType)) text = stripHtml(text);
    } else {
      return { ...base, note: `No text extractor for this file type (${contentType}).` };
    }
  } catch (err) {
    return { ...base, note: `Text extraction failed: ${(err as Error).message}` };
  }
  text = (text ?? "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) return { ...base, note: "Document contained no extractable text (possibly a scanned image)." };
  const truncated = text.length > maxChars;
  return { ...base, text: truncated ? text.slice(0, maxChars) : text, truncated };
}

function detectKind(bytes: Buffer, contentType: string, filename?: string): "pdf" | "docx" | "text" | "other" {
  const name = (filename ?? "").toLowerCase();
  if (bytes.subarray(0, 5).toString("latin1") === "%PDF-" || /pdf/i.test(contentType)) return "pdf";
  if (/officedocument\.wordprocessingml/i.test(contentType) || name.endsWith(".docx")) return "docx";
  // .docx is a zip; sniff when the server sends a generic content type
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && !name.match(/\.(xlsx|pptx|zip)$/)) return "docx";
  if (/^text\/|json|xml|rtf/i.test(contentType) || /\.(txt|md|html?|rtf|csv)$/.test(name)) return "text";
  return "other";
}

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}
