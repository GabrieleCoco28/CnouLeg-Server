// Ricezione dei file (multer) per ogni endpoint che li accetta.
// Ogni middleware risponde 400 con { status, error } se l'upload non rispetta i limiti.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Multer from "multer";
import { NOTE_MARKDOWN_MAX_BYTES } from "../config.js";
import {
    AVATAR_MAX_BYTES,
    AVATAR_MAX_INPUT_PIXELS,
    GEMINI_IMAGE_MAX_INPUT_PIXELS,
    ImageTooLargeError,
    prepareGeminiImage,
    toAvatarJpeg,
} from "../services/images.js";
import { NOTE_ATTACHMENT_FIELDS } from "../services/note-attachments.js";

const badRequest = (response, error) => response.status(400).send({ status: 400, error });

// ---------------------------------------------------------------------------
// Immagine di profilo (PUT /api/user)
// ---------------------------------------------------------------------------

const uploadAvatar = Multer({
    storage: Multer.memoryStorage(),
    limits: { fileSize: AVATAR_MAX_BYTES, files: 1 }
});

// Accetta al massimo un'immagine nel campo "avatar" e la converte in un JPEG
// AVATAR_SIZE×AVATAR_SIZE in request.avatarJpeg; risponde 400 se il file non va bene
export const uploadAvatarImage = (request, response, next) => {
    uploadAvatar.single("avatar")(request, response, async (err) => {
        if (err instanceof Multer.MulterError) {
            const error = err.code === "LIMIT_FILE_SIZE"
                ? `Image too large: max ${AVATAR_MAX_BYTES / 1024 / 1024} MB.`
                : err.code === "LIMIT_UNEXPECTED_FILE"
                    ? `Unexpected field "${err.field}": send one image in the "avatar" field.`
                    : err.message;
            return badRequest(response, error);
        }
        if (err) return next(err);
        if (!request.file) return next();

        try {
            request.avatarJpeg = await toAvatarJpeg(request.file.buffer);
        } catch (imageError) {
            return badRequest(response, imageError instanceof ImageTooLargeError
                ? `Image resolution too high: max ${AVATAR_MAX_INPUT_PIXELS / 1_000_000} megapixels.`
                : "Invalid image: send a JPEG, PNG, WebP, GIF or AVIF image.");
        }
        next();
    });
};

// ---------------------------------------------------------------------------
// Allegati delle note (POST e PUT /api/notes)
// ---------------------------------------------------------------------------

// I file arrivano in una cartella temporanea, mai in quella della nota: li sposta la route,
// solo dopo aver controllato tutto (vedi services/note-attachments.js)
const UPLOAD_TMP_DIR = path.join(os.tmpdir(), "cnouleg-uploads");
fs.mkdirSync(UPLOAD_TMP_DIR, { recursive: true });

const NOTE_FILE_FIELDS = Object.entries(NOTE_ATTACHMENT_FIELDS).map(([name, { max }]) => ({ name, maxCount: max }));
const uploadNote = Multer({ dest: UPLOAD_TMP_DIR, limits: { fieldSize: NOTE_MARKDOWN_MAX_BYTES } });

/** Messaggio per un errore di multer sui file di una nota */
function noteUploadError(err) {
    if (err.code === "LIMIT_UNEXPECTED_FILE") {
        const field = NOTE_ATTACHMENT_FIELDS[err.field];
        return field
            ? `Too many ${err.field}: the maximum is ${field.max}.`
            : `Unexpected field "${err.field}": send files in the images, videos or documents field.`;
    }
    return err.message;
}

// Risponde 400 con { status, error } per gli errori di multer (i file ricevuti li cancella multer)
const withNoteUploadErrors = (upload) => (request, response, next) => {
    upload(request, response, (err) => {
        if (err instanceof Multer.MulterError) return badRequest(response, noteUploadError(err));
        next(err);
    });
};

/**
 * Campi di testo e file di una nota (POST e PUT /api/notes): i file restano nella cartella
 * temporanea, in request.files per campo. La route deve sempre cancellarli alla fine
 * (removeTempFiles), anche in caso di errore.
 */
export const uploadNoteForm = withNoteUploadErrors(uploadNote.fields(NOTE_FILE_FIELDS));

// ---------------------------------------------------------------------------
// Foto di appunti da trascrivere con Gemini (POST /api/gemini)
// ---------------------------------------------------------------------------

const GEMINI_MAX_IMAGES = 4;
// Per file: le foto vengono ridotte dal server, quindi si accettano anche gli originali dei telefoni
const GEMINI_MAX_IMAGE_BYTES = 20 * 1024 * 1024;
// Limite di Gemini per una richiesta con i dati inline (base64), meno 1 MB per prompt e JSON
const GEMINI_MAX_INLINE_BYTES = 19 * 1024 * 1024;

const uploadGemini = Multer({
    storage: Multer.memoryStorage(),
    limits: { fileSize: GEMINI_MAX_IMAGE_BYTES }
});

// Accetta fino a GEMINI_MAX_IMAGES file nel campo "images", li prepara per Gemini
// (vedi prepareGeminiImage) e li mette in request.geminiImages, nell'ordine di caricamento.
// Risponde 400 se i file non rispettano i limiti o non sono immagini.
export const uploadGeminiImages = (request, response, next) => {
    uploadGemini.array("images", GEMINI_MAX_IMAGES)(request, response, async (err) => {
        if (err instanceof Multer.MulterError) {
            const error = err.code === "LIMIT_UNEXPECTED_FILE"
                ? (err.field === "images"
                    ? `Too many images: max ${GEMINI_MAX_IMAGES} allowed.`
                    : `Unexpected field "${err.field}": send the files in the "images" field.`)
                : err.code === "LIMIT_FILE_SIZE"
                    ? `Image too large: max ${GEMINI_MAX_IMAGE_BYTES / 1024 / 1024} MB per image.`
                    : err.message;
            return badRequest(response, error);
        }
        if (err) return next(err);

        const images = [];
        // Una alla volta: decodificare insieme più foto da 50 MP occuperebbe troppa memoria
        for (const [index, file] of (request.files ?? []).entries()) {
            try {
                images.push(await prepareGeminiImage(file));
            } catch (imageError) {
                return badRequest(response, imageError instanceof ImageTooLargeError
                    ? `Image ${index + 1} resolution too high: max ${GEMINI_IMAGE_MAX_INPUT_PIXELS / 1_000_000} megapixels.`
                    : `Image ${index + 1} is not a valid image: send JPEG, PNG, WebP, HEIC, GIF or AVIF images.`);
            }
            file.buffer = null; // l'originale non serve più: libera la memoria
        }

        // Il base64 aumenta la dimensione di 4/3: le foto ridotte stanno sotto il limite,
        // ma le HEIC inviate così come sono potrebbero superarlo
        const inlineBytes = images.reduce((total, image) => total + Math.ceil(image.data.length / 3) * 4, 0);
        if (inlineBytes > GEMINI_MAX_INLINE_BYTES) {
            return badRequest(response, "Images too large in total: send fewer or smaller images.");
        }

        request.geminiImages = images;
        next();
    });
};

// ---------------------------------------------------------------------------
// Documento da convertire in Markdown (POST /api/convert)
// ---------------------------------------------------------------------------

const uploadDocument = Multer({
    storage: Multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024, files: 1 } // 20 MB, un solo file
});

// Accetta un solo file nel campo "document" e risponde 400 in caso di errore di upload
export const uploadDocumentFile = (request, response, next) => {
    uploadDocument.single("document")(request, response, (err) => {
        if (err instanceof Multer.MulterError) {
            const error = err.code === "LIMIT_FILE_SIZE"
                ? "Document too large: max 20 MB."
                : err.code === "LIMIT_UNEXPECTED_FILE"
                    ? `Unexpected field "${err.field}": send one file in the "document" field.`
                    : err.message;
            return badRequest(response, error);
        }
        next(err);
    });
};
