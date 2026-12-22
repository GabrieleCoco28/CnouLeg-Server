import { Router } from "express";
import path from "node:path";
import mime from "mime-types";
import { PROFILE_PICS_DIR, CONTENT_DIR } from "../config.js";
import { isVersionedAvatar } from "../services/avatars.js";
import { resolveWithin } from "../utils/paths.js";

// File serviti al client: immagini di profilo e allegati delle note
const router = Router();

// Tipi che il browser eseguirebbe come pagine sul dominio dell'API (rischio XSS): sempre scaricati
const DOWNLOAD_ONLY_MIME_TYPES = new Set(["text/html", "application/xhtml+xml", "application/xml", "text/xml"]);
// Gli SVG si mostrano come immagini (anche nel testo delle note), ma senza script: anche
// aprendo il file direttamente, la CSP con sandbox non lascia eseguire niente
const SVG_CONTENT_SECURITY_POLICY = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

/**
 * Manda un file salvato, con ETag e Last-Modified (304 se non è cambiato) e Range. Senza
 * controlli sincroni sul disco: se il file non c'è risponde 404, se è una cartella 403,
 * togliendo le intestazioni preparate per il file
 */
function sendStoredFile(response, filePath, options = {}) {
    response.sendFile(filePath, { dotfiles: "allow", ...options }, (err) => {
        if (!err || response.headersSent) return;
        for (const header of ["Content-Type", "Content-Disposition", "Content-Security-Policy"]) response.removeHeader(header);
        response.status(err.code === "EISDIR" ? 403 : err.status ?? 500).end();
    });
}

router.get("/profile_pics/*path", (request, response) => {
    const filePath = resolveWithin(PROFILE_PICS_DIR, request.path.slice("/profile_pics/".length));
    if (!filePath) {
        return response.status(400).end();
    }

    response.set("Content-Type", "image/jpeg");
    response.set("X-Content-Type-Options", "nosniff");
    // Un nome con versione (<id>-<casuale>.jpeg) non cambia mai contenuto: in cache per un
    // anno, senza nemmeno ricontrollarlo. I vecchi <id>.jpeg vengono sovrascritti, quindi
    // restano col default di sendFile (max-age=0: il browser ricontrolla, 304 se è uguale).
    // sendFile imposta Cache-Control solo se manda il file, mai su un errore
    const versioned = path.dirname(filePath) === PROFILE_PICS_DIR && isVersionedAvatar(path.basename(filePath));
    sendStoredFile(response, filePath, versioned ? { maxAge: "1y", immutable: true } : {});
});

router.get("/content/*path", (request, response) => {
    const filePath = resolveWithin(CONTENT_DIR, request.path.slice("/content/".length));
    if (!filePath) {
        return response.status(400).end();
    }

    const mimeType = mime.lookup(filePath) || "application/octet-stream";
    response.set("X-Content-Type-Options", "nosniff");
    if (DOWNLOAD_ONLY_MIME_TYPES.has(mimeType)) {
        response.set("Content-Type", "application/octet-stream");
        response.set("Content-Disposition", "attachment");
    } else {
        response.set("Content-Type", mimeType);
        if (mimeType === "image/svg+xml") response.set("Content-Security-Policy", SVG_CONTENT_SECURITY_POLICY);
    }

    // Il Content-Type impostato sopra non viene sostituito da sendFile
    sendStoredFile(response, filePath);
});

export default router;
