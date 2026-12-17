// File delle immagini di profilo in PROFILE_PICS_DIR.
// Ogni upload ha un nome nuovo, <userId>-<casuale>.jpeg: un nome indica sempre la stessa
// immagine, quindi può restare in cache per sempre, e cambiando foto cambia l'URL.
// I profili più vecchi possono avere ancora <userId>.jpeg, che va servito senza cache
// lunga finché l'utente non cambia foto.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PROFILE_PICS_DIR } from "../config.js";
import { resolveWithin } from "../utils/paths.js";

const VERSIONED_NAME = /^[0-9a-f]{24}-[A-Za-z0-9_-]{16}\.jpeg$/;
// Un file non più usato si elimina solo dopo questo tempo: se l'utente salva da due schede
// quasi insieme, il file dell'altro upload non viene eliminato prima che finisca nel profilo
const STALE_AFTER_MS = 60 * 60 * 1000;

/** true se name è un nome con versione (<userId>-<casuale>.jpeg), che non cambia mai contenuto */
export const isVersionedAvatar = (name) => VERSIONED_NAME.test(name);

/** Nome nuovo per un'immagine dell'utente: 16 caratteri casuali dopo l'id */
export const newAvatarName = (userId) => `${userId}-${crypto.randomBytes(12).toString("base64url")}.jpeg`;

/** Salva l'immagine col nome indicato; non sovrascrive mai un file esistente */
export async function writeAvatar(name, jpeg) {
    await fs.promises.writeFile(path.join(PROFILE_PICS_DIR, name), jpeg, { flag: "wx" });
}

/** Elimina l'immagine name, se è un file della cartella. Lancia se l'eliminazione non riesce */
export async function removeAvatar(name) {
    const file = name ? resolveWithin(PROFILE_PICS_DIR, name) : null;
    if (!file || path.dirname(file) !== PROFILE_PICS_DIR) return;
    await fs.promises.rm(file, { force: true });
}

/** Immagini dell'utente nella cartella: <userId>.jpeg e <userId>-*.jpeg */
export async function userAvatarNames(userId) {
    let names;
    try {
        names = await fs.promises.readdir(PROFILE_PICS_DIR);
    } catch (err) {
        if (err.code === "ENOENT") return [];
        throw err;
    }
    return names.filter((name) => name === `${userId}.jpeg` || (name.startsWith(`${userId}-`) && isVersionedAvatar(name)));
}

/**
 * Elimina le immagini dell'utente diverse da keep (l'immagine del profilo, "" se non c'è)
 * e più vecchie di un'ora: i file rimasti orfani se il server si è fermato a metà di un
 * cambio di foto, o se l'eliminazione della foto precedente non era riuscita.
 */
export async function removeStaleAvatars(userId, keep) {
    for (const name of await userAvatarNames(userId)) {
        if (name === keep) continue;
        const file = path.join(PROFILE_PICS_DIR, name);
        const stat = await fs.promises.stat(file).catch(() => null);
        if (!stat?.isFile() || Date.now() - stat.mtimeMs < STALE_AFTER_MS) continue;
        await fs.promises.rm(file, { force: true });
    }
}
