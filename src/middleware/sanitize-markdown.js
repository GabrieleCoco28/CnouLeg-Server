import fs from "node:fs";
import path from "node:path";
import { CONTENT_DIR } from "../config.js";
import { sanitizeMarkdown, UnsafeMarkdownError } from "../services/markdown-sanitizer.js";

// Ripulisce il markdown della nota (request.body.markdown) prima che venga salvato:
// vedi services/markdown-sanitizer.js. Va dopo multer, che legge il corpo multipart.
export async function sanitizeNoteMarkdown(request, response, next) {
    if (typeof request.body?.markdown !== "string") return next();
    try {
        request.body.markdown = sanitizeMarkdown(request.body.markdown);
    } catch (err) {
        if (!(err instanceof UnsafeMarkdownError)) return next(err);
        // Nuova nota: gli allegati già caricati non servono più
        if (request.generated_id) {
            await fs.promises.rm(path.join(CONTENT_DIR, String(request.generated_id)), { recursive: true, force: true });
        }
        return response.status(400).send({
            status: 400,
            error: "The note contains HTML that could not be made safe: remove the raw HTML and try again.",
        });
    }
    next();
}
