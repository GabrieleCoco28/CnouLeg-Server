import { Router } from "express";
import fs from "node:fs";
import mime from "mime-types";
import { PROFILE_PICS_DIR, CONTENT_DIR } from "../config.js";
import { resolveWithin } from "../utils/paths.js";

// File serviti al client: immagini di profilo e allegati delle note
const router = Router();

// Tipi che il browser potrebbe eseguire sullo stesso dominio (rischio XSS): vanno forzati in download
const EXECUTABLE_MIME_TYPES = new Set([
    "text/html", "application/xhtml+xml", "image/svg+xml", "application/xml", "text/xml"
]);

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
    } else {
        const fileContent = fs.readFileSync(filePath);
        response.set('Content-Type', 'image/jpeg');
        response.set('X-Content-Type-Options', 'nosniff');
        return response.send(fileContent);
    }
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
    response.set('X-Content-Type-Options', 'nosniff');

    // File che il browser potrebbe eseguire (HTML, SVG, XML): forzane il download invece di mostrarli inline
    if (EXECUTABLE_MIME_TYPES.has(mimeType)) {
        response.set('Content-Type', 'application/octet-stream');
        response.set('Content-Disposition', 'attachment');
        return response.send(fs.readFileSync(filePath));
    }

    if (mimeType.split("/")[0] === "video") {
        const stat = fs.statSync(filePath);
        const fileSize = stat.size;
        const range = request.headers.range;
        if (range) {
            const parts = range.replace(/bytes=/, '').split('-');
            const start = parseInt(parts[0], 10);
            const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
            const chunkSize = end - start + 1;
            const file = fs.createReadStream(filePath, { start, end });
            const head = {
                'Content-Range': `bytes ${start}-${end}/${fileSize}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': chunkSize,
                'Content-Type': mimeType,
            };

            response.writeHead(206, head);
            file.pipe(response);
        } else {
            const head = {
                'Content-Length': fileSize,
                'Content-Type': mimeType,
            };

            response.writeHead(200, head);
            fs.createReadStream(filePath).pipe(response);
        }
    } else {
        const fileContent = fs.readFileSync(filePath);
        return response.header({
            'Content-Type': mimeType
        }).send(fileContent);
    }
});

export default router;
