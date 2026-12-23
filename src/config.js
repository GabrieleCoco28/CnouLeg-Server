import path from "node:path";
import { fileURLToPath } from "node:url";

// Cartella del progetto (quella di index.js): i percorsi dei dati non dipendono dalla cartella di avvio
export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const PROFILE_PICS_DIR = path.join(ROOT_DIR, "profile_pics");
export const CONTENT_DIR = path.join(ROOT_DIR, "content");
export const CERTS_DIR = path.join(ROOT_DIR, "certs");

export const HTTPS_PORT = 443;

// Dimensione massima del Markdown di una nota: è il limite di multer per un campo
// del form (fieldSize, 1 MB). Lo usa anche /api/convert per non restituire
// documenti che poi non si potrebbero salvare.
export const NOTE_MARKDOWN_MAX_BYTES = 1024 * 1024;

// Lunghezze massime dei testi (in caratteri): i testi più lunghi vengono troncati.
// Scuola e materia valgono sia per il profilo sia per la nota (class e subject)
export const SCHOOL_MAX_LENGTH = 100;
export const SUBJECT_MAX_LENGTH = 80;
export const NOTE_TITLE_MAX_LENGTH = 100;
export const COMMENT_MAX_LENGTH = 2000;
