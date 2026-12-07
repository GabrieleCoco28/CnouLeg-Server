// Elaborazione delle immagini con sharp: immagini di profilo e foto allegate alle note
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

/** L'immagine supera il limite di pixel in ingresso */
export class ImageTooLargeError extends Error { }
/** Il file non è un'immagine che sharp sa leggere */
export class InvalidImageError extends Error { }

const isPixelLimitError = (err) => /pixel limit/i.test(err.message);

/** Fattore di riduzione (≤ 1) per stare entro i pixel e il lato massimi */
function scaleToFit(width, height, { maxPixels, maxSide }) {
    return Math.min(1, Math.sqrt(maxPixels / (width * height)), maxSide / Math.max(width, height));
}

/** Dimensioni dopo l'orientamento EXIF (le foto in verticale hanno larghezza e altezza scambiate) */
const orientedSize = (metadata) => metadata.autoOrient ?? metadata;

// ---------------------------------------------------------------------------
// Immagini di profilo: il client le ritaglia già a 256×256, ma il server non si fida
// e le rielabora con sharp prima di salvarle (dimensione, formato e metadati garantiti)
// ---------------------------------------------------------------------------

export const AVATAR_SIZE = 256;
export const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
// Pixel massimi in ingresso (circa 6000×4000): blocca le immagini "bomba" che,
// pur pesando poco come file, occuperebbero gigabyte di memoria una volta decodificate
export const AVATAR_MAX_INPUT_PIXELS = 24_000_000;

/**
 * Converte l'immagine caricata in un JPEG AVATAR_SIZE×AVATAR_SIZE.
 * Lancia ImageTooLargeError oltre AVATAR_MAX_INPUT_PIXELS, InvalidImageError se non è un'immagine.
 */
export async function toAvatarJpeg(buffer) {
    try {
        return await sharp(buffer, {
            limitInputPixels: AVATAR_MAX_INPUT_PIXELS,
            animated: false // delle GIF/WebP animate tiene solo il primo fotogramma
        })
            .rotate() // applica l'orientamento EXIF delle foto da telefono
            .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover" })
            .flatten({ background: "#ffffff" }) // le trasparenze diventano bianche
            .jpeg({ quality: 85, mozjpeg: true }) // senza withMetadata: EXIF e GPS vengono rimossi
            .toBuffer();
    } catch (err) {
        throw isPixelLimitError(err) ? new ImageTooLargeError() : new InvalidImageError();
    }
}

// ---------------------------------------------------------------------------
// Foto allegate alle note
// ---------------------------------------------------------------------------

/**
 * Compressione delle foto allegate alle note, con gli stessi compromessi del client
 * (ATTACHMENT_COMPRESSION in image-compression.core.ts): il client di solito le manda
 * già compresse e qui non cambia nulla, ma chi chiama l'API direttamente (o un browser
 * che non sa comprimere) non può più salvare foto enormi.
 * - fino a ~5 MP e 8192 px di lato: abbastanza per leggere appunti e lavagne ingranditi;
 * - WebP qualità 82 per le foto, 90 per PNG (screenshot, schemi: il testo mostra prima gli artefatti);
 * - restano com'erano: GIF (animazioni), SVG (vettoriali), immagini piccole (≤ 200 KB) o
 *   già in WebP/AVIF che non vanno ridimensionate, e quelle per cui il risparmio è < 10%.
 */
const NOTE_IMAGE_COMPRESSION = {
    maxPixels: 5_000_000,
    maxSide: 8192,
    photoQuality: 82,
    graphicsQuality: 90,
    keepBelowBytes: 200 * 1024,
    minSaving: 0.1,
};
// Pixel massimi in ingresso (circa 200 MP, le foto più grandi dei telefoni attuali):
// oltre, l'immagine viene rifiutata invece di occupare gigabyte di memoria
export const NOTE_IMAGE_MAX_INPUT_PIXELS = 200_000_000;
// Formati (rilevati dal contenuto, non dall'estensione) che non si ricodificano mai
const NOTE_IMAGE_KEEP_FORMATS = new Set(["gif", "svg"]);
// Formati già efficienti: si ricodificano solo se vanno ridimensionati
const NOTE_IMAGE_COMPACT_FORMATS = new Set(["webp", "heif"]);
// Grafica: qualità più alta
const NOTE_IMAGE_GRAPHICS_FORMATS = new Set(["png"]);

/**
 * Comprime un'immagine già salvata su disco da multer. Se conviene la sostituisce
 * con la versione WebP (foto.jpg -> foto.webp) e aggiorna file.originalname, che
 * è il nome registrato nella nota. Le immagini che sharp non sa leggere restano
 * come sono. Lancia ImageTooLargeError oltre NOTE_IMAGE_MAX_INPUT_PIXELS.
 * usedNames: nomi degli altri allegati della nota, per non sovrascriverli.
 */
export async function compressNoteImage(file, usedNames) {
    const options = NOTE_IMAGE_COMPRESSION;
    const input = { limitInputPixels: NOTE_IMAGE_MAX_INPUT_PIXELS, failOn: "error" };

    let metadata;
    try {
        metadata = await sharp(file.path, input).metadata();
    } catch (err) {
        if (isPixelLimitError(err)) throw new ImageTooLargeError();
        console.warn(`Immagine non riconosciuta, salvata senza compressione: ${file.originalname}`);
        return;
    }
    if (NOTE_IMAGE_KEEP_FORMATS.has(metadata.format)) return;

    const { width, height } = orientedSize(metadata);
    const scale = scaleToFit(width, height, options);
    const resize = scale < 1;
    if (!resize && (file.size <= options.keepBelowBytes || NOTE_IMAGE_COMPACT_FORMATS.has(metadata.format))) return;

    const quality = NOTE_IMAGE_GRAPHICS_FORMATS.has(metadata.format) ? options.graphicsQuality : options.photoQuality;
    let output;
    try {
        output = await sharp(file.path, { ...input, animated: false })
            .rotate()
            .resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), { fit: "fill" })
            .webp({ quality })
            .toBuffer();
    } catch {
        // Es. HEIC: sharp ne legge le dimensioni ma non sa decodificarlo
        console.warn(`Immagine non decodificabile, salvata senza compressione: ${file.originalname}`);
        return;
    }

    // Già ben compressa: meglio l'originale che una seconda perdita di qualità per pochi byte
    if (!resize && output.length > file.size * (1 - options.minSaving)) return;

    const name = uniqueName(webpName(file.originalname), usedNames, file.originalname);
    await fs.promises.writeFile(path.join(file.destination, name), output);
    if (name !== file.originalname) {
        await fs.promises.unlink(file.path);
        usedNames.delete(file.originalname);
        usedNames.add(name);
    }
    file.originalname = name;
    file.path = path.join(file.destination, name);
    file.size = output.length;
}

// ---------------------------------------------------------------------------
// Foto di appunti da trascrivere con Gemini
// ---------------------------------------------------------------------------

/**
 * Gemini 3 assegna a ogni immagine un budget fisso di token (1120 con media_resolution
 * "high", il default) e la riduce da solo: oltre ~2-3 MP i pixel in più non vengono
 * usati, allungano solo l'upload e rischiano di superare il limite di 20 MB per richiesta.
 * - fino a ~5 MP: il doppio di quanto serve a "high", margine anche per "ultra_high";
 * - JPEG qualità 90: la scrittura a mano ha tratti sottili, meglio pochi artefatti;
 * - orientamento EXIF applicato (le foto arrivano dritte) e metadati rimossi (GPS compreso).
 */
const GEMINI_IMAGE = {
    maxPixels: 5_000_000,
    maxSide: 8192,
    quality: 90,
};
// Pixel massimi in ingresso, come per gli allegati delle note
export const GEMINI_IMAGE_MAX_INPUT_PIXELS = 200_000_000;

/**
 * Prepara una foto (file di multer in memoria) per Gemini: { data, mimeType }.
 * Le HEIC/HEIF degli iPhone, che sharp non sa decodificare ma Gemini accetta,
 * vengono inviate così come sono. Lancia ImageTooLargeError oltre
 * GEMINI_IMAGE_MAX_INPUT_PIXELS, InvalidImageError se non è un'immagine.
 */
export async function prepareGeminiImage(file) {
    const image = sharp(file.buffer, {
        limitInputPixels: GEMINI_IMAGE_MAX_INPUT_PIXELS,
        failOn: "error",
        animated: false,
    });
    try {
        const { width, height } = orientedSize(await image.metadata());
        const scale = scaleToFit(width, height, GEMINI_IMAGE);
        const data = await image
            .rotate()
            .resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), { fit: "fill" })
            .flatten({ background: "#ffffff" }) // le trasparenze diventano bianche, come il foglio
            .jpeg({ quality: GEMINI_IMAGE.quality, mozjpeg: true }) // senza withMetadata: EXIF e GPS rimossi
            .toBuffer();
        return { data, mimeType: "image/jpeg" };
    } catch (err) {
        if (isPixelLimitError(err)) throw new ImageTooLargeError();
        if (isHeif(file.buffer)) {
            return { data: file.buffer, mimeType: /^image\/heif$/i.test(file.mimetype) ? "image/heif" : "image/heic" };
        }
        throw new InvalidImageError();
    }
}

/** Contenitore HEIF/HEIC: "ftyp" all'offset 4 con un marchio della famiglia HEIF */
function isHeif(buffer) {
    if (buffer.length < 12 || buffer.toString("latin1", 4, 8) !== "ftyp") return false;
    return /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(buffer.toString("latin1", 8, 12));
}

/** foto.HEIC compressa diventa foto.webp: il tipo servito si ricava dall'estensione */
function webpName(name) {
    const dot = name.lastIndexOf(".");
    return `${(dot > 0 ? name.slice(0, dot) : name) || "image"}.webp`;
}

/** Evita di sovrascrivere un altro allegato (foto.jpg e foto.png diventerebbero entrambe foto.webp) */
function uniqueName(name, usedNames, currentName) {
    if (name === currentName || !usedNames.has(name)) return name;
    const dot = name.lastIndexOf(".");
    for (let i = 1; ; i++) {
        const candidate = `${name.slice(0, dot)}-${i}${name.slice(dot)}`;
        if (!usedNames.has(candidate)) return candidate;
    }
}
