/**
 * File nuovi di una nota (POST e PUT /api/notes).
 *
 * multer li salva in una cartella temporanea: qui si controllano, si comprimono le foto,
 * si sceglie il nome definitivo e solo alla fine si spostano nella cartella della nota.
 * Così un errore a qualsiasi punto non lascia file nella nota, e un file nuovo non
 * sovrascrive mai un allegato esistente, nemmeno uno che sta per essere eliminato.
 */
import fs from "node:fs";
import path from "node:path";
import { CONTENT_DIR } from "../config.js";
import { ImageTooLargeError, NOTE_IMAGE_MAX_INPUT_PIXELS, compressNoteImage, webpName } from "./images.js";

/** Errore da restituire al client con questo status e messaggio ({ status, error }) */
export class AttachmentRequestError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

// Campi dei file: il campo dice il tipo dell'allegato e il massimo per nota.
// L'ordine è quello di elaborazione: prima le foto, poi i video, poi i documenti
export const NOTE_ATTACHMENT_FIELDS = {
    images: { type: "image", max: 10, mime: /^image\// },
    videos: { type: "video", max: 5, mime: /^video\// },
    documents: { type: "document", max: 5, mime: null },
};

/** Cartella degli allegati di una nota */
export const noteDirectory = (noteId) => path.join(CONTENT_DIR, String(noteId));

/**
 * busboy (multer 1.x) decodifica il nome del file come latin1, mentre i browser lo mandano
 * in UTF-8: "schema è.png" arriverebbe come "schema Ã¨.png". Si riconverte solo se il
 * risultato è UTF-8 valido, così un nome già decodificato bene resta com'è.
 */
export function decodeFileName(name) {
    if (!/[\u0080-ÿ]/.test(name) || /[^\u0000-ÿ]/.test(name)) return name;
    const decoded = Buffer.from(name, "latin1").toString("utf8");
    return decoded.includes("�") ? name : decoded;
}

/** Nome sicuro per il disco: senza percorso né caratteri di controllo, al massimo 150 caratteri */
export function safeFileName(name) {
    const base = String(name).split(/[\\/]/).pop();
    const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(-150);
    return clean && clean !== "." && clean !== ".." ? clean : "file";
}

/**
 * Nome non ancora usato, senza distinguere maiuscole e minuscole, con lo schema del client:
 * nome.ext, nome-2.ext, nome-3.ext... used: Set dei nomi in minuscolo, a cui viene aggiunto.
 */
export function uniqueName(name, used) {
    const dot = name.lastIndexOf(".");
    const base = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : "";
    let candidate = name;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${base}-${n}${extension}`;
    used.add(candidate.toLowerCase());
    return candidate;
}

/** Nomi già usati nella nota, in minuscolo: allegati elencati e file presenti nella cartella */
export async function usedNames(noteId, contents = []) {
    const onDisk = await fs.promises.readdir(noteDirectory(noteId)).catch(() => []);
    return new Set([...contents.map((content) => content.path), ...onDisk].map((name) => name.toLowerCase()));
}

/** Tutti i file ricevuti da multer, nell'ordine di elaborazione */
export function receivedFiles(files = {}) {
    return Object.keys(NOTE_ATTACHMENT_FIELDS).flatMap((field) => (files[field] ?? []).map((file) => ({ field, file })));
}

/**
 * Controlla tipi e limiti prima di elaborare i file. kept: allegati che restano nella
 * nota ({ type, path }). Lancia AttachmentRequestError 400.
 */
export function validateAttachments(files, kept = []) {
    for (const [field, { mime, max, type }] of Object.entries(NOTE_ATTACHMENT_FIELDS)) {
        const received = files[field] ?? [];
        if (mime && received.some((file) => !mime.test(file.mimetype))) {
            throw new AttachmentRequestError(400, `Invalid file in ${field}: send only ${type} files.`);
        }
        if (kept.filter((content) => content.type === type).length + received.length > max) {
            throw new AttachmentRequestError(400, `Too many ${field}: the maximum is ${max}.`);
        }
    }
}

/**
 * Comprime le foto (una alla volta) e sceglie il nome definitivo di ogni file, ancora
 * nella cartella temporanea. used: nomi già usati (vedi usedNames), aggiornato.
 * Restituisce [{ type, receivedName, path, tempPath }] nell'ordine di elaborazione.
 * Lancia AttachmentRequestError 400 per una foto oltre il limite di pixel.
 */
export async function prepareAttachments(files, used) {
    const prepared = [];
    for (const { field, file } of receivedFiles(files)) {
        const receivedName = decodeFileName(file.originalname);
        let name = safeFileName(receivedName);
        if (field === "images") {
            try {
                if (await compressNoteImage(file)) name = safeFileName(webpName(name));
            } catch (err) {
                if (err instanceof ImageTooLargeError) {
                    throw new AttachmentRequestError(400, `Image resolution too high: max ${NOTE_IMAGE_MAX_INPUT_PIXELS / 1_000_000} megapixels.`);
                }
                throw err;
            }
        }
        prepared.push({ type: NOTE_ATTACHMENT_FIELDS[field].type, receivedName, path: uniqueName(name, used), tempPath: file.path });
    }
    return prepared;
}

/**
 * Nomi da riscrivere nel markdown: nome ricevuto -> nome finale, per i file salvati con
 * un altro nome. Solo se il nome ricevuto non è ambiguo, cioè non è il nome di un altro
 * allegato della nota (rimasto o nuovo) né quello ricevuto da un altro file nuovo:
 * altrimenti non si sa a quale file si riferisca il testo, che resta com'è.
 */
export function referenceRenames(prepared, kept = []) {
    const lower = (name) => name.toLowerCase();
    const finalNames = new Set([...kept, ...prepared].map((attachment) => lower(attachment.path)));
    const receivedCount = new Map();
    for (const { receivedName } of prepared) receivedCount.set(lower(receivedName), (receivedCount.get(lower(receivedName)) ?? 0) + 1);

    const renames = new Map();
    for (const { receivedName, path: finalName } of prepared) {
        if (receivedName === finalName) continue;
        if (finalNames.has(lower(receivedName)) || receivedCount.get(lower(receivedName)) > 1) continue;
        renames.set(receivedName, finalName);
    }
    return renames;
}

/** Sposta un file; fra file system diversi (la cartella temporanea e content) lo copia */
async function moveFile(from, to) {
    try {
        await fs.promises.rename(from, to);
    } catch (err) {
        if (err.code !== "EXDEV") throw err;
        await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL);
        await fs.promises.unlink(from);
    }
}

/**
 * Sposta i file preparati nella cartella della nota con il nome definitivo. Restituisce i
 * percorsi scritti, da passare a removeFiles per annullare. Se uno spostamento fallisce
 * cancella quelli già fatti e rilancia l'errore.
 */
export async function moveAttachments(noteId, prepared) {
    const folder = noteDirectory(noteId);
    await fs.promises.mkdir(folder, { recursive: true });
    const moved = [];
    try {
        for (const attachment of prepared) {
            const destination = path.join(folder, attachment.path);
            await moveFile(attachment.tempPath, destination);
            moved.push(destination);
        }
    } catch (err) {
        await removeFiles(moved);
        throw err;
    }
    return moved;
}

/** Percorso su disco di un allegato elencato nella nota, solo se sta direttamente nella sua cartella */
export function attachmentFilePath(noteId, name) {
    const folder = path.resolve(noteDirectory(noteId));
    const filePath = path.resolve(folder, String(name));
    return path.dirname(filePath) === folder ? filePath : null;
}

/** Cancella dei file, ignorando quelli che non esistono più */
export async function removeFiles(paths) {
    await Promise.all(paths.map((filePath) => fs.promises.rm(filePath, { force: true })));
}

/** Cancella i file temporanei ricevuti da multer (anche quelli già convertiti in WebP) */
export async function removeTempFiles(files = {}) {
    const paths = Object.values(files).flat().flatMap((file) => [file.path, `${file.path}.webp`]);
    await removeFiles(paths);
}
