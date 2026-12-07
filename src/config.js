import path from "node:path";
import { fileURLToPath } from "node:url";

// Cartella del progetto (quella di index.js): i percorsi dei dati non dipendono dalla cartella di avvio
export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const PROFILE_PICS_DIR = path.join(ROOT_DIR, "profile_pics");
export const CONTENT_DIR = path.join(ROOT_DIR, "content");
export const CERTS_DIR = path.join(ROOT_DIR, "certs");

export const HTTPS_PORT = 443;
