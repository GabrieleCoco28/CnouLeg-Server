import path from "node:path";
import { Router } from "express";
import { PDFDocument } from "pdf-lib";
import { NOTE_MARKDOWN_MAX_BYTES } from "../config.js";
import { authenticateToken } from "../middleware/auth.js";
import { uploadDocumentFile, uploadGeminiImages } from "../middleware/uploads.js";
import { csvToMarkdown } from "../services/csv.js";
import { convertPdf, transcribeImages } from "../services/gemini.js";
import { PANDOC_INPUT_FORMATS, convertWithPandoc } from "../services/pandoc.js";
import { respondWithKeepAlive } from "../utils/keep-alive.js";

// Conversioni in Markdown: foto di appunti (Gemini) e documenti (pandoc, PDF con Gemini)
const router = Router();

// Limiti per i PDF inviati a Gemini: la richiesta inline non deve superare 20 MB
// e il base64 aumenta la dimensione di circa 1/3, quindi il PDF deve restare sotto ~14 MB
const PDF_MAX_PAGES = 10;
const PDF_MAX_BYTES = 14 * 1024 * 1024;

router.post("/api/gemini", authenticateToken, uploadGeminiImages, async (request, response) => {
    if (!request.geminiImages || request.geminiImages.length === 0) {
        return response.status(400).send({ status: 400, error: "No image file provided." });
    }

    await respondWithKeepAlive(request, response, () => transcribeImages(request.geminiImages));
});

// Converte un PDF in Markdown con Gemini (max PDF_MAX_PAGES pagine)
async function convertPdfWithGemini(request, response) {
    const buffer = request.file.buffer;

    // Controlla che sia davvero un PDF (firma "%PDF-") e non solo un file rinominato
    if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") {
        return response.status(400).send({ status: 400, error: "The file is not a valid PDF." });
    }
    if (buffer.length > PDF_MAX_BYTES) {
        return response.status(400).send({ status: 400, error: "PDF too large: max 14 MB." });
    }

    let pageCount;
    try {
        const pdf = await PDFDocument.load(buffer, { ignoreEncryption: true, updateMetadata: false });
        pageCount = pdf.getPageCount();
    } catch (err) {
        return response.status(422).send({ status: 422, error: "Unable to read the PDF: it may be corrupted or encrypted." });
    }
    if (pageCount > PDF_MAX_PAGES) {
        return response.status(400).send({
            status: 400,
            error: `PDF too long: ${pageCount} pages, max ${PDF_MAX_PAGES} allowed.`
        });
    }

    await respondWithKeepAlive(request, response, () => convertPdf(buffer));
}

// Tabelle di testo convertite qui (csv.js): null = separatore da indovinare
const CSV_FORMATS = { ".csv": null, ".tsv": "\t" };
const SUPPORTED_EXTENSIONS = [...Object.keys(PANDOC_INPUT_FORMATS), ...Object.keys(CSV_FORMATS), ".pdf"];

// Il Markdown convertito deve poter essere salvato come nota
function sendMarkdown(response, markdown) {
    if (Buffer.byteLength(markdown) > NOTE_MARKDOWN_MAX_BYTES) {
        return response.status(400).send({
            status: 400,
            error: "Converted document too long: max 1 MB of Markdown, split the file into smaller parts."
        });
    }
    response.send({ status: 200, response: markdown });
}

// Converte un documento in Markdown: .pdf con Gemini, .csv e .tsv qui, gli altri con pandoc
router.post("/api/convert", authenticateToken, uploadDocumentFile, async (request, response) => {
    if (!request.file) {
        return response.status(400).send({ status: 400, error: "No document provided." });
    }

    const extension = path.extname(request.file.originalname).toLowerCase();
    if (extension === ".pdf") {
        return convertPdfWithGemini(request, response);
    }
    if (Object.hasOwn(CSV_FORMATS, extension)) {
        return sendMarkdown(response, csvToMarkdown(request.file.buffer, CSV_FORMATS[extension]));
    }

    const format = Object.hasOwn(PANDOC_INPUT_FORMATS, extension) ? PANDOC_INPUT_FORMATS[extension] : null;
    if (!format) {
        return response.status(400).send({
            status: 400,
            error: `Unsupported format: allowed ${SUPPORTED_EXTENSIONS.join(", ")}.`
        });
    }

    try {
        const result = await convertWithPandoc(request.file.buffer, format);
        if (result.error) {
            return response.status(422).send({ status: 422, error: `Conversion failed: ${result.error}` });
        }
        sendMarkdown(response, result.output);
    } catch (error) {
        console.error("Errore pandoc:", error);
        response.status(502).send({ status: 502, error: "Conversion service unavailable." });
    }
});

export default router;
