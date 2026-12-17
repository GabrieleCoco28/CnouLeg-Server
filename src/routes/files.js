import { Router } from "express";
import fs from "node:fs";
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

router.get("/profile_pics/*path", (request, response) => {
    const filePath = resolveWithin(PROFILE_PICS_DIR, request.path.slice("/profile_pics/".length));
    if (!filePath) {
        return response.status(400).end();
    }

    if (!fs.existsSync(filePath)) {
        return response.status(404).end();
    }

    if (fs.statSync(filePath).isDirectory()) {
        return response.status(403).end();
    }

    response.set("Content-Type", "image/jpeg");
    response.set("X-Content-Type-Options", "nosniff");
    // Un nome con versione (<id>-<casuale>.jpeg) non cambia mai contenuto: in cache per un
    // anno, senza nemmeno ricontrollarlo. I vecchi <id>.jpeg vengono sovrascritti, quindi
    // restano col default di sendFile (max-age=0: il browser ricontrolla, 304 se è uguale).
    // sendFile imposta Cache-Control solo se manda il file, mai su un errore
    const versioned = path.dirname(filePath) === PROFILE_PICS_DIR && isVersionedAvatar(path.basename(filePath));
    const options = versioned ? { maxAge: "1y", immutable: true } : {};
    response.sendFile(filePath, options, (err) => {
        if (err && !response.headersSent) response.status(err.status ?? 500).end();
    });
});

router.get("/content/*path", (request, response) => {
    const filePath = resolveWithin(CONTENT_DIR, request.path.slice("/content/".length));
    if (!filePath) {
        return response.status(400).end();
    }

    if (!fs.existsSync(filePath)) {
        return response.status(404).end();
    }

    if (fs.statSync(filePath).isDirectory()) {
        return response.status(403).end();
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

    // sendFile gestisce ETag e Last-Modified (304 se il file non è cambiato) e le richieste
    // Range dei video. Il Content-Type impostato sopra non viene sostituito
    response.sendFile(filePath, { dotfiles: "allow" }, (err) => {
        if (err && !response.headersSent) response.status(err.status ?? 500).end();
    });
});

export default router;
