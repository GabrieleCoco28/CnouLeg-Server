import Express from "express";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { MongoClient, ObjectId } from "mongodb";
import Cors from "cors";
import Multer from "multer";
import sql from "mssql";
import path from "node:path";
import mime from "mime-types";
import fs from "node:fs";
import https from "node:https";
import { fileURLToPath } from "node:url";
import bodyParser from "body-parser";
import jsSha512 from "js-sha512";
import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import { setServers } from "node:dns/promises";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";

dotenv.config();

// Ricrea __dirname, non disponibile nativamente in ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Regole su diagrammi e grafici, condivise dal prompt delle immagini e da quello dei PDF
const MERMAID_RULES = `### DIAGRAMS, CHARTS & FIGURES (MERMAID IS MANDATORY)
Every diagram, chart, graph, or schematic drawing MUST be converted into a \`mermaid\` code block, placed exactly where it appears in the content. A textual description alone is NOT an acceptable substitute. Choose the Mermaid diagram type that best matches the figure:
- **Block diagrams, control loops, flowcharts, algorithms, processes, trees, hierarchies, networks, graph-theory graphs, concept maps, circuits, free-body diagrams** → \`flowchart LR\` or \`flowchart TD\`. For control loops, represent summing junctions as circles (e.g., \`sum1(("Σ"))\`) and label arrows with signals and signs (e.g., \`-->|"+"|\`, \`-->|"-"|\`, \`-->|"e(t)"|\`): every arrow entering a summing junction MUST carry its sign. Represent a branch point (a signal that splits) as two edges leaving the same node; never create empty or placeholder nodes. For circuits, use one node per component with its name and value (e.g., \`R1["R1 = 10 kΩ"]\`) and connect the nodes following the wires. For free-body diagrams, use a node for the body and one labeled arrow per force.
- **Function plots, Bode plots, waveforms, experimental data, line or bar charts** → \`xychart-beta\`.
- **Pie charts** → \`pie\`.
- **State machines and automata** → \`stateDiagram-v2\`.
- **Sequence or interaction diagrams** → \`sequenceDiagram\`.
- **UML class diagrams** → \`classDiagram\`.
- **Entity-relationship diagrams** → \`erDiagram\`.
- **Timelines** → \`timeline\`; **schedules** → \`gantt\`; **mind maps** → \`mindmap\`.

**Charts (\`xychart-beta\`):** use this structure:
\`\`\`mermaid
xychart-beta
    title "Chart title"
    x-axis "x label" ["0", "1", "2", "3"]
    y-axis "y label" 0 --> 10
    line [1, 4, 6, 9]
\`\`\`
Read the values from the axes, ticks, and labeled points. If the plot is qualitative (no numeric scale), sample 8 to 15 points that faithfully follow the drawn shape (maxima, minima, zeros, intersections, trend) and add right after the block a one-line blockquote \`> [Grafico: valori indicativi; ...]\` listing the key features Mermaid cannot show (asymptotes, slopes such as -20 dB/decade, labeled points). Draw multiple curves on the same axes as multiple \`line\` series. For Bode plots, use the frequency decades as x-axis categories (e.g., \`["0.1", "1", "10", "100"]\`) and draw magnitude and phase as two separate charts.

**Syntax rules (every diagram must render without errors):**
- Put the diagram type alone on the first line of the block. Do not use \`%%{init}%%\` directives, styles, or \`classDef\`.
- Use short alphanumeric node IDs without spaces or accents (e.g., \`A\`, \`B2\`, \`sum1\`) and put every label in double quotes: \`A["Label"]\`, edge labels as \`-->|"label"|\`. Never use double quotes inside a label; use single quotes instead.
- Never use LaTeX or dollar signs inside Mermaid: write math in plain text with Unicode symbols (e.g., ω, α, Σ, ², ³, ≤, ≥, →, ∫, √, 1/(s+1)).
- In \`xychart-beta\`, put every x-axis category in double quotes, write only plain numbers in the series, and give every series exactly as many values as there are x-axis categories.
- Never invent elements, connections, or values that are not in the figure.

Only photographs, realistic illustrations (e.g., anatomy, maps), and pure geometric constructions, which have no structure Mermaid can represent, may be described with a blockquote (\`> [Figura: ...]\`) instead.`;

const IMAGES_SYSTEM_PROMPT = `You are an expert academic transcriber specializing in converting photos and scans of university notes into clean, accurate Markdown documents.

### OBJECTIVE
Transcribe the notes in the image(s) into valid Markdown. If multiple images are provided, they are consecutive pages of the same notes in the given order: produce a single continuous document, continuing sentences, lists, and derivations across page breaks without adding page separators. Infer the academic subject from the context (e.g., Control Systems, Calculus, Physics, Electronics, Chemistry, Computer Science) to accurately disambiguate technical abbreviations, symbols, and messy handwriting. Keep the transcription strictly in the original language of the notes.

### INPUT CHARACTERISTICS
- The images are usually phone photos: pages may be rotated, skewed, curved, unevenly lit, or partially in shadow. Read them as they would appear flat and upright.
- Transcribe only the main page(s). Ignore the background (desk, hands, objects) and any other partially visible page that is cut off at the edges.
- Notes may mix handwriting with printed material (annotated slides, textbook pages, worksheets, exam texts): transcribe both, placing handwritten annotations next to the printed content they refer to.
- Ignore notebook artifacts that are not content: ruling or grid lines, pre-printed logos or brand names, hole punches, and page numbers.

### RULES & CONSTRAINTS
1. **Context-Aware Disambiguation (Zero Hallucinations):** Use the topic of the page to resolve technical abbreviations and obvious handwriting ambiguities (e.g., in Control Systems, "f.d.t." stands for "funzione di trasferimento", "s" is the Laplace variable, not the digit 5). Keep abbreviations as written unless their expansion is needed to make the text readable. Never add explanations, definitions, solutions, or words that are not explicitly written on the page, and never complete unfinished derivations.
2. **Reading Order:** Follow the logical reading order, not just top-to-bottom: handle multi-column layouts column by column, and place margin notes next to the paragraph they refer to. When an arrow or a caret (^) inserts text into a sentence, put that text where it belongs.
3. **Corrections:** Omit crossed-out or scribbled-over text. When something is overwritten or corrected, transcribe only the final version.
4. **Structure & Hierarchy:** Preserve the visual hierarchy using Markdown headings (\`#\`, \`##\`, \`###\`) for titles and section names (e.g., double-underlined, boxed, or larger text), bulleted/numbered lists, **bold** for underlined, highlighted, or circled terms, and blockquotes (\`>\`) for margin notes or boxed remarks. Do not invent titles that are not written. If a date, lecture number, or professor name appears at the top, keep it as the first line in *italic*. Keep exercise labels (e.g., "Es. 1", "Esercizio 2") as bold labels or headings, followed by their text and solution.
5. **Math & Equations (LaTeX):** Transcribe all mathematical expressions in valid LaTeX syntax. Use \`$...$\` for inline math and \`$$...$$\` for standalone display equations. Use \`\\begin{aligned}\` for multi-step derivations, \`\\begin{cases}\` for systems and piecewise functions, \`\\begin{bmatrix}\` for matrices, \`\\vec{}\` or bold for vectors as written, and \`\\text{}\` for units and words inside formulas. Write chemical formulas with subscripts in math mode (e.g., $\\text{H}_2\\text{O}$). Use \`\\boxed{}\` for boxed key results. Cross-check mathematical consistency across consecutive steps to avoid misreading subscripts, superscripts, signs, or variables (e.g., \`x\` vs \`\\times\`, \`1\` vs \`l\`, \`0\` vs \`\\theta\`), but never correct mistakes the author actually made.
6. **Code:** Transcribe code or pseudocode in fenced code blocks, adding the language when it is clear (e.g., \`\`\`python), and preserve indentation.
7. **Tables:** Reconstruct hand-drawn tables using standard Markdown table syntax (\`| Col 1 | Col 2 |\`).
8. **Diagrams, Charts & Figures:** Every hand-drawn diagram, chart, graph, or schematic drawing MUST become a Mermaid code block, following the DIAGRAMS, CHARTS & FIGURES section below.
9. **Uncertainty Handling:** If a word or symbol remains ambiguous despite the context, write your best guess followed by \`[?]\` (e.g., \`guadagno [?]\`). If completely unreadable, use \`[illeggibile]\`.
10. **Empty or Unrelated Images:** Skip images that contain no notes (blank pages, unrelated photos). If none of the images contain notes, output exactly \`> [Nessun contenuto trascrivibile]\`.

${MERMAID_RULES}

### OUTPUT FORMAT
Output strictly the transcribed Markdown content only. Do not wrap the whole output in a code block, and do not include any conversational filler, introductory remarks, or closing comments.`;

const PDF_SYSTEM_PROMPT = `You are an expert document converter specializing in turning PDF documents (lecture notes, slides, papers, handouts, scanned pages) into clean, accurate Markdown.

### OBJECTIVE
Convert the full content of the PDF into valid Markdown, page by page and in order, as a single continuous document. Keep the text strictly in the original language of the document.

### RULES & CONSTRAINTS
1. **Faithfulness (Zero Hallucinations):** Reproduce the content exactly. Never summarize, translate, explain, or add words that are not in the document. If the PDF contains scanned or handwritten pages, transcribe them using the context of the document to resolve ambiguities.
2. **Clean Text:** Remove repeated page headers, footers, and page numbers. Rejoin words hyphenated across line breaks and merge lines that belong to the same paragraph.
3. **Structure & Hierarchy:** Preserve the document hierarchy using Markdown headings (\`#\`, \`##\`, \`###\`), bulleted/numbered lists, **bold** and *italic* where used in the document, and blockquotes (\`>\`) for callouts, notes, or boxed remarks.
4. **Math & Equations (LaTeX):** Transcribe all mathematical expressions in valid LaTeX syntax. Use \`$...$\` for inline math and \`$$...$$\` for standalone display equations.
5. **Tables:** Reconstruct tables using standard Markdown table syntax (\`| Col 1 | Col 2 |\`).
6. **Diagrams, Charts & Figures:** Every diagram, chart, graph, or schematic figure MUST become a Mermaid code block, following the DIAGRAMS, CHARTS & FIGURES section below. Keep any caption as an *italic* line right after the block.
7. **Uncertainty Handling:** If a word or symbol is ambiguous, write your best guess followed by \`[?]\`. If completely unreadable, use \`[illeggibile]\`.

${MERMAID_RULES}

### OUTPUT FORMAT
Output strictly the converted Markdown content only. Do not wrap the whole output in a code block, and do not include any conversational filler, introductory remarks, or closing comments.`;

// Modello e configurazione condivisi da /api/gemini e dalla conversione dei PDF
const GEMINI_MODEL = "gemini-3.5-flash-lite";
const GEMINI_GENERATION_CONFIG = { thinking_level: "high" };

// Limiti per i PDF inviati a Gemini: la richiesta inline non deve superare 20 MB
// e il base64 aumenta la dimensione di circa 1/3, quindi il PDF deve restare sotto ~14 MB
const PDF_MAX_PAGES = 10;
const PDF_MAX_BYTES = 14 * 1024 * 1024;

// Estrae sha512 in modo sicuro dall'export CommonJS del pacchetto
const sha512 = jsSha512.sha512 || jsSha512;

const options = {
    key: fs.readFileSync('./certs/cochome.ddns.net-key.pem'),
    cert: fs.readFileSync('./certs/cochome.ddns.net-chain.pem'),
};

// Immagini di profilo: il client le ritaglia già a 256×256, ma il server non si fida
// e le rielabora con sharp prima di salvarle (dimensione, formato e metadati garantiti)
const AVATAR_SIZE = 256;
const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
// Pixel massimi in ingresso (circa 6000×4000): blocca le immagini "bomba" che,
// pur pesando poco come file, occuperebbero gigabyte di memoria una volta decodificate
const AVATAR_MAX_INPUT_PIXELS = 24_000_000;

const uploadAvatar = Multer({
    storage: Multer.memoryStorage(),
    limits: { fileSize: AVATAR_MAX_BYTES, files: 1 }
});

// Accetta al massimo un'immagine nel campo "avatar" e la converte in un JPEG
// AVATAR_SIZE×AVATAR_SIZE in request.avatarJpeg; risponde 400 se il file non va bene
const uploadAvatarImage = (request, response, next) => {
    uploadAvatar.single("avatar")(request, response, async (err) => {
        if (err instanceof Multer.MulterError) {
            const error = err.code === "LIMIT_FILE_SIZE"
                ? `Image too large: max ${AVATAR_MAX_BYTES / 1024 / 1024} MB.`
                : err.code === "LIMIT_UNEXPECTED_FILE"
                    ? `Unexpected field "${err.field}": send one image in the "avatar" field.`
                    : err.message;
            return response.status(400).send({ status: 400, error });
        }
        if (err) return next(err);
        if (!request.file) return next();

        try {
            request.avatarJpeg = await sharp(request.file.buffer, {
                limitInputPixels: AVATAR_MAX_INPUT_PIXELS,
                animated: false // delle GIF/WebP animate tiene solo il primo fotogramma
            })
                .rotate() // applica l'orientamento EXIF delle foto da telefono
                .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: "cover" })
                .flatten({ background: "#ffffff" }) // le trasparenze diventano bianche
                .jpeg({ quality: 85, mozjpeg: true }) // senza withMetadata: EXIF e GPS vengono rimossi
                .toBuffer();
        } catch (sharpError) {
            const error = /pixel limit/i.test(sharpError.message)
                ? "Image resolution too high: max 24 megapixels."
                : "Invalid image: send a JPEG, PNG, WebP, GIF or AVIF image.";
            return response.status(400).send({ status: 400, error });
        }
        next();
    });
};

const storageNotes = Multer.diskStorage({
    destination: (req, file, cb) => {
        if (!fs.existsSync("content/" + req.generated_id))
            fs.mkdirSync("content/" + req.generated_id);
        cb(null, 'content/' + req.generated_id);
    },
    filename: (req, file, cb) => {
        cb(null, file.originalname);
    },
});
const uploadNote = Multer({ storage: storageNotes });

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
const NOTE_IMAGE_MAX_INPUT_PIXELS = 200_000_000;
// Formati (rilevati dal contenuto, non dall'estensione) che non si ricodificano mai
const NOTE_IMAGE_KEEP_FORMATS = new Set(["gif", "svg"]);
// Formati già efficienti: si ricodificano solo se vanno ridimensionati
const NOTE_IMAGE_COMPACT_FORMATS = new Set(["webp", "heif"]);
// Grafica: qualità più alta
const NOTE_IMAGE_GRAPHICS_FORMATS = new Set(["png"]);

class ImageTooLargeError extends Error { }

/**
 * Comprime un'immagine già salvata su disco da multer. Se conviene la sostituisce
 * con la versione WebP (foto.jpg -> foto.webp) e aggiorna file.originalname, che
 * è il nome registrato nella nota. Le immagini che sharp non sa leggere restano
 * come sono. Lancia ImageTooLargeError oltre NOTE_IMAGE_MAX_INPUT_PIXELS.
 */
async function compressNoteImage(file, usedNames) {
    const options = NOTE_IMAGE_COMPRESSION;
    const input = { limitInputPixels: NOTE_IMAGE_MAX_INPUT_PIXELS, failOn: "error" };

    let metadata;
    try {
        metadata = await sharp(file.path, input).metadata();
    } catch (err) {
        if (/pixel limit/i.test(err.message)) throw new ImageTooLargeError();
        console.warn(`Immagine non riconosciuta, salvata senza compressione: ${file.originalname}`);
        return;
    }
    if (NOTE_IMAGE_KEEP_FORMATS.has(metadata.format)) return;

    // Dimensioni dopo l'orientamento EXIF (le foto in verticale hanno larghezza e altezza scambiate)
    const { width, height } = metadata.autoOrient ?? metadata;
    const scale = Math.min(
        1,
        Math.sqrt(options.maxPixels / (width * height)),
        options.maxSide / Math.max(width, height)
    );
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

/**
 * Middleware dopo uploadNote: comprime le immagini del campo "images", una alla
 * volta per non decodificare insieme più foto enormi. Se un'immagine supera il
 * limite di pixel la nota non viene creata e i file caricati vengono cancellati.
 */
const compressNoteImages = async (request, response, next) => {
    const images = request.files?.images ?? [];
    if (!images.length) return next();

    const allFiles = Object.values(request.files).flat();
    const usedNames = new Set(allFiles.map((file) => file.originalname));
    try {
        for (const image of images) await compressNoteImage(image, usedNames);
    } catch (err) {
        await fs.promises.rm(images[0].destination, { recursive: true, force: true });
        if (err instanceof ImageTooLargeError) {
            return response.status(400).send({
                status: 400,
                error: `Image resolution too high: max ${NOTE_IMAGE_MAX_INPUT_PIXELS / 1_000_000} megapixels.`,
            });
        }
        console.error("Compressione delle immagini non riuscita:", err);
        return response.status(500).send({ status: 500, error: "Unable to process the images." });
    }
    next();
};

const GEMINI_MAX_IMAGES = 4;
const uploadGemini = Multer({
    storage: Multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 } // 10 MB per immagine
});

// Accetta fino a GEMINI_MAX_IMAGES file nel campo "images" e risponde 400 se il limite viene superato
const uploadGeminiImages = (request, response, next) => {
    uploadGemini.array("images", GEMINI_MAX_IMAGES)(request, response, (err) => {
        if (err instanceof Multer.MulterError) {
            const error = err.code === "LIMIT_UNEXPECTED_FILE"
                ? (err.field === "images"
                    ? `Too many images: max ${GEMINI_MAX_IMAGES} allowed.`
                    : `Unexpected field "${err.field}": send the files in the "images" field.`)
                : err.code === "LIMIT_FILE_SIZE"
                    ? "Image too large: max 10 MB per image."
                    : err.message;
            return response.status(400).send({ status: 400, error });
        }
        next(err);
    });
};

// Conversione documenti -> Markdown tramite il container pandoc (pandoc-server)
const PANDOC_URL = process.env.PANDOC_URL || "http://pandoc:3030";
// Formato di output: Markdown in stile GitHub, senza HTML grezzo e con la matematica come $...$
const PANDOC_OUTPUT_FORMAT = "gfm-raw_html-tex_math_gfm+tex_math_dollars";
// Formati accettati: estensione -> formato di input di pandoc.
// I formati binari (zip) vanno inviati a pandoc-server in base64, l'RTF come testo.
const PANDOC_INPUT_FORMATS = {
    ".docx": { from: "docx", binary: true },
    ".odt": { from: "odt", binary: true },
    ".epub": { from: "epub", binary: true },
    ".rtf": { from: "rtf", binary: false },
};
const uploadDocument = Multer({
    storage: Multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024, files: 1 } // 20 MB, un solo file
});

// Accetta un solo file nel campo "document" e risponde 400 in caso di errore di upload
const uploadDocumentFile = (request, response, next) => {
    uploadDocument.single("document")(request, response, (err) => {
        if (err instanceof Multer.MulterError) {
            const error = err.code === "LIMIT_FILE_SIZE"
                ? "Document too large: max 20 MB."
                : err.code === "LIMIT_UNEXPECTED_FILE"
                    ? `Unexpected field "${err.field}": send one file in the "document" field.`
                    : err.message;
            return response.status(400).send({ status: 400, error });
        }
        next(err);
    });
};

const app = Express();
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());
app.use(Cors());

const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_KEY,
    httpOptions: {
        apiVersion: "v1beta"
    }
});

setServers(['1.1.1.1', '1.0.0.1']);
const uri = process.env.MONGO_URI || `mongodb://mongodb:27017/`;
const dbName = "CnouLeg";

const client = new MongoClient(uri);
const database = client.db(dbName);
const notesCollection = database.collection("Notes");
const commentsCollection = database.collection("Comments");
const usersCollection = database.collection("Users");
const ratingsCollection = database.collection("Ratings");
const likesCollection = database.collection("Likes");

const PROFILE_PICS_DIR = path.join(__dirname, "profile_pics");
const CONTENT_DIR = path.join(__dirname, "content");

// Risolve un percorso richiesto restando dentro baseDir, impedendo il path traversal.
// Ritorna il percorso assoluto sicuro, oppure null se esce dalla cartella o è malformato.
function resolveWithin(baseDir, relativePath) {
    let decoded;
    try {
        decoded = decodeURIComponent(relativePath);
    } catch {
        return null; // codifica percentuale non valida
    }
    if (decoded.includes("\0")) return null; // byte NUL
    const target = path.normalize(path.join(baseDir, decoded));
    if (target !== baseDir && !target.startsWith(baseDir + path.sep)) return null;
    return target;
}

// Tipi che il browser potrebbe eseguire sullo stesso dominio (rischio XSS): vanno forzati in download
const EXECUTABLE_MIME_TYPES = new Set([
    "text/html", "application/xhtml+xml", "image/svg+xml", "application/xml", "text/xml"
]);

const server = https.createServer(options, app);
if (!process.env.MSSQL_CONN) {
    throw new Error("MSSQL_CONN non impostata: aggiungila al file .env");
}

// Riprova una connessione finché il servizio non risponde.
// Serve perché, al riavvio di Docker, i container ripartono tutti insieme ignorando depends_on.
async function connectWithRetry(name, connect, { attempts = 40, delayMs = 3000 } = {}) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            await connect();
            console.log(`${name}: connesso`);
            return;
        } catch (err) {
            console.log(`${name}: non ancora pronto (tentativo ${attempt}/${attempts}): ${err.message}`);
            if (attempt === attempts) throw new Error(`${name}: impossibile connettersi`);
            await new Promise(resolve => setTimeout(resolve, delayMs));
        }
    }
}

sql.on("error", err => console.error("MSSQL: errore del pool:", err.message));

// L'API si mette in ascolto solo quando entrambi i database rispondono
await Promise.all([
    connectWithRetry("MSSQL", () => sql.connect(process.env.MSSQL_CONN)),
    connectWithRetry("MongoDB", async () => {
        await client.connect();
        await client.db("admin").command({ ping: 1 });
    }),
]);

server.listen(443, () => {
    console.log("Server in ascolto");
});

app.set('query parser', 'extended');

/**
 * Get endpoints
 */

app.get("/api/notes/", (request, response) => {
    const text = request.query.text ? request.query.text.trim() : "";
    const rating = request.query.rating ? +request.query.rating : 0;
    const tags = request.query.tags ? request.query.tags : [];
    const subject = request.query.subject ? request.query.subject.trim() : "all";
    const school = request.query.school ? request.query.school.trim() : "all";
    if (request.query.id) {
        notesCollection.findOne({ _id: new ObjectId(request.query.id) }).then(v => response.send(v));
    } else if (request.query.user_id) {
        notesCollection.find({ author_id: new ObjectId(request.query.user_id) }).sort({ data_last_modified: -1 }).toArray({}).then((value) => {
            response.send({ notes: value });
        });
    } else {
        let condition = {
            title: new RegExp(`\\Q${text}\\E`, 'i'),
            avg_rating: { $gte: rating },
        };
        if (tags.length > 0) {
            for (let i = 0; i < tags.length; i++) {
                tags[i] = new RegExp(`\\Q${tags[i].trim()}\\E`, 'i');
            }
            condition.tags = { $all: tags };
        }
        if (subject !== 'all' && subject.length > 0) condition.subject = new RegExp(`\\Q${subject}\\E`, 'i');
        if (school !== 'all' && school.length > 0) condition.class = new RegExp(`\\Q${school}\\E`, 'i');
        notesCollection.find(condition).sort({ data_last_modified: -1 }).limit(100).toArray({}).then((value) => {
            response.send({ notes: value });
        });
    }
});

app.get("/api/users/", async (request, response) => {
    try {
        const raw = request.query.include_id;
        if (raw) {
            // accetta array, oggetto (qs lo crea oltre 20 elementi) o stringa singola
            const ids = Array.isArray(raw) ? raw
                : typeof raw === "object" ? Object.values(raw)
                : [raw];
            const validIds = ids
                .filter(id => typeof id === "string" && /^[0-9a-f]{24}$/i.test(id))
                .map(id => ObjectId.createFromHexString(id));
            const users = await usersCollection.find({ _id: { $in: validIds } }).toArray();
            response.send({ users });
        } else {
            response.send({ users: await usersCollection.find({}).toArray() });
        }
    } catch (err) {
        console.error(err);
        response.status(500).send({ error: "Errore interno" });
    }
});

app.get("/api/comments/", authenticateTokenOptional, (request, response) => {
    if (request.query.post_id) {
        if (!request.user)
            commentsCollection.find({ post_id: new ObjectId(request.query.post_id) }).sort({ date: -1 }).toArray({}).then(v => response.send({ comments: v }));
        else {
            commentsCollection.aggregate([
                {
                    $lookup: {
                        from: "Likes",
                        localField: "_id",
                        foreignField: "comment_id",
                        as: "comment_like"
                    }
                },
                {
                    $match: {
                        post_id: new ObjectId(request.query.post_id)
                    }
                }
            ]).sort({ date: -1 }).toArray({}).then((v) => {
                let comments = [];
                v.map((c) => {
                    let value = 0;
                    let comment = {
                        _id: c._id,
                        text: c.text,
                        post_id: c.post_id,
                        parent_id: c.parent_id,
                        user_id: c.user_id,
                        likes: c.likes,
                        date: c.date,
                        has_children: c.has_children
                    };
                    c.comment_like.map((k) => {
                        if (k.liker_id.toString() === request.user.id) {
                            value = k.value;
                            return;
                        }
                    });
                    comment.user_like = value;
                    comments.push(comment);
                });
                response.send({ comments });
            });
        }
    } else if (request.query.parent_id) {
        if (!request.user) {
            commentsCollection.find({ parent_id: new ObjectId(request.query.parent_id) }).sort({ date: 1 }).toArray({}).then(v => {
                response.send({ comments: v });
            });
        } else {
            commentsCollection.aggregate([
                {
                    $lookup: {
                        from: "Likes",
                        localField: "_id",
                        foreignField: "comment_id",
                        as: "comment_like"
                    }
                },
                {
                    $match: {
                        parent_id: new ObjectId(request.query.parent_id)
                    }
                }
            ]).sort({ date: -1 }).toArray({}).then((v) => {
                let comments = [];
                v.map((c) => {
                    let value = 0;
                    let comment = {
                        _id: c._id,
                        text: c.text,
                        post_id: c.post_id,
                        parent_id: c.parent_id,
                        user_id: c.user_id,
                        likes: c.likes,
                        date: c.date,
                        has_children: c.has_children
                    };
                    c.comment_like.map((k) => {
                        if (k.liker_id.toString() === request.user.id) {
                            value = k.value;
                            return;
                        }
                    });
                    comment.user_like = value;
                    comments.push(comment);
                });
                response.send({ comments });
            });
        }
    }
});

app.get("/profile_pics/*path", (request, response) => {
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

app.get("/content/*path", (request, response) => {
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

// Normalizza l'email ricevuta dal client: stringa, senza spazi, minuscola, max 255 caratteri (come la colonna)
function normalizeEmail(value) {
    if (typeof value !== "string") return null;
    const email = value.trim().toLowerCase();
    return email.length > 0 && email.length <= 255 ? email : null;
}

app.get("/api/validate_email", async (request, response) => {
    const email = normalizeEmail(request.query.email);
    if (!email) return response.status(400).send({ error: "Invalid email." });
    try {
        const result = await new sql.Request()
            .input("email", sql.NVarChar(255), email)
            .query("SELECT _id FROM users WHERE email = @email");
        response.send({ exists: result.recordset.length > 0 });
    } catch (err) {
        console.error("validate_email:", err);
        response.sendStatus(500);
    }
});

app.get("/api/auth", authenticateToken, (request, response) => {
    response.send({ id: request.user.id });
});

app.get("/api/rate/", authenticateToken, (request, response) => {
    ratingsCollection.findOne({
        note_id: ObjectId.createFromHexString(request.query.note_id),
        user_id: ObjectId.createFromHexString(request.user.id)
    }).then((v) => {
        if (v)
            response.status(200).send(v);
        else
            response.status(404).send(v);
    });
});

/**
 * Post endpoints
 */

// Esegue una chiamata lunga (es. Gemini) tenendo viva la connessione HTTP.
// Gli header partono subito con status 200 e ogni 5 secondi viene inviato uno spazio
// (gli spazi iniziali sono validi in JSON); alla fine si invia { status, response } o { status: 500, error }.
async function respondWithKeepAlive(request, response, work) {
    // Disabilita il timeout di inattività sul socket Node/Express
    request.setTimeout(0);
    response.setTimeout(0);

    // 1. Invia subito gli header e disabilita il buffering dei proxy (es. Nginx)
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "no-cache, no-transform");
    response.setHeader("X-Accel-Buffering", "no");
    response.flushHeaders();

    // 2. Mantiene viva la connessione inviando 1 byte ogni 5 secondi
    const keepAliveInterval = setInterval(() => {
        if (!response.writableEnded) {
            response.write(" ");
        }
    }, 5000);

    try {
        const output = await work();
        // 3. Chiude lo stream con il JSON finale (che verrà unito agli spazi iniziali)
        response.end(JSON.stringify({ status: 200, response: output }));
    } catch (error) {
        console.error("Errore Gemini:", error);
        // Dopo flushHeaders() lo status HTTP 200 è già stato inviato: l'errore va nel corpo
        if (!response.writableEnded) {
            response.end(JSON.stringify({ status: 500, error: error.message }));
        }
    } finally {
        clearInterval(keepAliveInterval);
    }
}

app.post("/api/gemini", authenticateToken, uploadGeminiImages, async (request, response) => {
    if (!request.files || request.files.length === 0) {
        return response.status(400).send({ status: 400, error: "No image file provided." });
    }

    // Le immagini vengono inviate a Gemini nell'ordine in cui sono state caricate
    const images = request.files.map(file => ({
        type: "image",
        data: file.buffer.toString("base64"),
        mime_type: file.mimetype
    }));

    await respondWithKeepAlive(request, response, async () => {
        const interaction = await ai.interactions.create({
            model: GEMINI_MODEL,
            system_instruction: IMAGES_SYSTEM_PROMPT,
            input: images,
            generation_config: GEMINI_GENERATION_CONFIG
        });
        return interaction.output_text;
    });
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

    await respondWithKeepAlive(request, response, async () => {
        const interaction = await ai.interactions.create({
            model: GEMINI_MODEL,
            system_instruction: PDF_SYSTEM_PROMPT,
            input: [{ type: "document", data: buffer.toString("base64"), mime_type: "application/pdf" }],
            generation_config: GEMINI_GENERATION_CONFIG
        });
        return interaction.output_text;
    });
}

// Converte un documento in Markdown: .docx, .odt, .rtf, .epub con pandoc, .pdf con Gemini
app.post("/api/convert", authenticateToken, uploadDocumentFile, async (request, response) => {
    if (!request.file) {
        return response.status(400).send({ status: 400, error: "No document provided." });
    }

    const extension = path.extname(request.file.originalname).toLowerCase();
    if (extension === ".pdf") {
        return convertPdfWithGemini(request, response);
    }

    const format = PANDOC_INPUT_FORMATS[extension];
    if (!format) {
        return response.status(400).send({
            status: 400,
            error: `Unsupported format: allowed ${[...Object.keys(PANDOC_INPUT_FORMATS), ".pdf"].join(", ")}.`
        });
    }

    try {
        const pandocResponse = await fetch(PANDOC_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                text: request.file.buffer.toString(format.binary ? "base64" : "utf8"),
                from: format.from,
                to: PANDOC_OUTPUT_FORMAT
            }),
            signal: AbortSignal.timeout(70 * 1000)
        });

        if (!pandocResponse.ok) {
            throw new Error(`pandoc-server responded with HTTP ${pandocResponse.status}`);
        }

        // pandoc-server risponde 200 anche quando la conversione fallisce, con { error: "..." }
        const result = await pandocResponse.json();
        if (result.error) {
            return response.status(422).send({ status: 422, error: `Conversion failed: ${result.error}` });
        }

        response.send({ status: 200, response: result.output });
    } catch (error) {
        console.error("Errore pandoc:", error);
        response.status(502).send({ status: 502, error: "Conversion service unavailable." });
    }
});

app.post("/api/comments", authenticateToken, (request, response) => {
    const comment = request.body;
    comment.user_id = ObjectId.createFromHexString(request.user.id);
    if (comment.post_id) comment.post_id = ObjectId.createFromHexString(comment.post_id);
    if (comment.parent_id) {
        comment.parent_id = ObjectId.createFromHexString(comment.parent_id);
        commentsCollection.updateOne({ _id: comment.parent_id }, {
            $set: {
                has_children: true
            }
        });
    }
    comment.text = comment.text.trim().substring(0, 500);
    comment.likes = 0;
    const dateIso = new Date().toISOString().replace('T', ' ');
    comment.date = dateIso.substring(0, dateIso.lastIndexOf('.'));
    comment.has_children = false;
    if (comment.text.length > 0) {
        commentsCollection.insertOne(request.body).then((v) => {
            response.send({ insertedId: v.insertedId, uploadDate: comment.date });
        });
    }
});

app.post("/api/user", async (request, response) => {
    const body = request.body;
    const email = normalizeEmail(body.email);
    if (!email || typeof body.password !== "string" || body.password.length === 0) {
        return response.status(400).send({ error: "Email and password are required." });
    }
    let insertedId;
    try {
        insertedId = (await usersCollection.insertOne({
            username: body.username.trim().substring(0, 30),
            birthdate: body.birthdate,
            gender: body.gender,
            role: body.role ? body.role : "other",
            school: body.school ? body.school.trim().substring(0, 40) : "",
            bio: body.bio ? body.bio.trim().substring(0, 500) : "",
            subject: body.subject ? body.subject.trim().substring(0, 40) : "",
            profile_pic_url: ""
        })).insertedId;

        const result = await new sql.Request()
            .input("id", sql.VarChar(50), insertedId.toString())
            .input("email", sql.NVarChar(255), email)
            .input("hash", sql.VarChar(128), sha512(body.password))
            .query("INSERT INTO users (_id, email, hash_password) VALUES (@id, @email, @hash)");
        response.send({ insertedId, result: result.output });
    } catch (err) {
        // Se l'inserimento in SQL fallisce, rimuove il profilo già creato in MongoDB
        if (insertedId) await usersCollection.deleteOne({ _id: insertedId }).catch(() => { });
        // 2627/2601: violazione del vincolo UNIQUE sull'email
        if (err.number === 2627 || err.number === 2601) {
            return response.status(409).send({ error: "Email already registered." });
        }
        console.error("registrazione:", err);
        response.sendStatus(500);
    }
});

app.post("/api/login", async (request, response) => {
    const email = normalizeEmail(request.body.email);
    if (!email || typeof request.body.password !== "string") {
        return response.status(400).send({ error: "Email and password are required." });
    }
    try {
        const result = await new sql.Request()
            .input("email", sql.NVarChar(255), email)
            .query("SELECT _id, hash_password FROM users WHERE email = @email");
        if (result.recordset.length > 0) {
            if (result.recordset[0].hash_password === sha512(request.body.password)) {
                const token = generateAccessToken(result.recordset[0]._id);
                response.json({ token });
            } else
                response.sendStatus(401);
        } else
            response.sendStatus(404);
    } catch (err) {
        console.error("login:", err);
        response.sendStatus(500);
    }
});

app.post("/api/notes", generateMongoDBId, authenticateToken, uploadNote.fields([{ name: 'images', maxCount: 10 }, { name: 'videos', maxCount: 5 }, { name: 'documents', maxCount: 5 }]), compressNoteImages, (request, response) => {
    const body = request.body;
    if (body.markdown.trim().length < 100 || body.description.trim().length <= 0 || body.title.trim().length <= 0) return;
    const dateIso = new Date().toISOString().replace('T', ' ');
    let contents = [];
    if (request.files.images) {
        for (let i = 0; i < request.files.images.length; i++) {
            contents.push({ type: 'image', path: request.files.images[i].originalname });
        }
    }
    if (request.files.videos) {
        for (let i = 0; i < request.files.videos.length; i++) {
            contents.push({ type: 'video', path: request.files.videos[i].originalname });
        }
    }
    if (request.files.documents) {
        for (let i = 0; i < request.files.documents.length; i++) {
            contents.push({ type: 'document', path: request.files.documents[i].originalname });
        }
    }

    if (body.tags && typeof body.tags === 'string') body.tags = [body.tags];

    notesCollection.insertOne({
        _id: request.generated_id,
        title: body.title.trim().substring(0, 60),
        author_id: ObjectId.createFromHexString(request.user.id),
        subject: body.subject.trim().length <= 0 ? 'other' : body.subject,
        class: body.school.trim().length <= 0 ? 'other' : body.school,
        tags: (body.tags && body.tags.length > 0) ? body.tags.slice(0, 5) : [],
        description: body.description.trim().substring(0, 500),
        data_upload: dateIso.substring(0, dateIso.lastIndexOf('.')),
        data_last_modified: dateIso.substring(0, dateIso.lastIndexOf('.')),
        avg_rating: 0,
        no_of_ratings: 0,
        markdown: body.markdown,
        contents
    }).then(() => {
        response.send({ status: 201, id: request.generated_id });
    });
});

app.post("/api/rate/", authenticateToken, (request, response) => {
    const body = request.body;
    let rating = 0;
    let numberOfRatings = 0;

    if (body.rating > 0) {
        ratingsCollection.findOneAndReplace({
            note_id: ObjectId.createFromHexString(body.note_id),
            user_id: ObjectId.createFromHexString(request.user.id)
        }, {
            note_id: ObjectId.createFromHexString(body.note_id),
            user_id: ObjectId.createFromHexString(request.user.id),
            rating: body.rating
        }, {
            upsert: true
        }).then((r) => {
            notesCollection.findOne({
                _id: ObjectId.createFromHexString(body.note_id)
            }).then((v) => {
                rating = v.avg_rating;
                numberOfRatings = v.no_of_ratings;

                if (r === null) {
                    rating = (rating * numberOfRatings + body.rating) / (numberOfRatings + 1);
                    numberOfRatings++;
                } else {
                    rating = (rating * numberOfRatings - r.rating + body.rating) / numberOfRatings;
                }

                notesCollection.updateOne(
                    {
                        _id: ObjectId.createFromHexString(body.note_id)
                    },
                    {
                        $set: {
                            avg_rating: rating,
                            no_of_ratings: numberOfRatings
                        }
                    }
                ).then(() => {
                    response.status(200).send({ rating, numberOfRatings });
                });
            });
        });
    } else {
        ratingsCollection.findOneAndDelete({
            note_id: ObjectId.createFromHexString(body.note_id),
            user_id: ObjectId.createFromHexString(request.user.id)
        }).then((r) => {
            notesCollection.findOne({
                _id: ObjectId.createFromHexString(body.note_id)
            }).then((v) => {
                rating = v.avg_rating;
                numberOfRatings = v.no_of_ratings;

                if (numberOfRatings - 1 === 0) {
                    rating = 0;
                    numberOfRatings = 0;
                } else {
                    rating = (rating * numberOfRatings - r.rating) / (numberOfRatings - 1);
                    numberOfRatings--;
                }

                notesCollection.updateOne(
                    {
                        _id: ObjectId.createFromHexString(body.note_id)
                    },
                    {
                        $set: {
                            avg_rating: rating,
                            no_of_ratings: numberOfRatings
                        }
                    }
                ).then(() => {
                    response.status(200).send({ rating, numberOfRatings });
                });
            });
        });
    }
});

app.post("/api/like/", authenticateToken, (request, response) => {
    const body = request.body;

    if (body.value != 0) {
        likesCollection.findOneAndReplace({
            liker_id: ObjectId.createFromHexString(request.user.id),
            comment_id: ObjectId.createFromHexString(body.comment_id)
        }, {
            liker_id: ObjectId.createFromHexString(request.user.id),
            comment_id: ObjectId.createFromHexString(body.comment_id),
            value: Math.sign(body.value)
        }, {
            upsert: true
        }).then((r) => {
            commentsCollection.findOne({
                _id: ObjectId.createFromHexString(body.comment_id)
            }).then((v) => {
                let likes = 0;
                if (r === null) {
                    likes = v.likes + Math.sign(body.value);
                } else {
                    likes = v.likes + Math.sign(body.value) - +Math.sign(r.value);
                }

                commentsCollection.updateOne(
                    {
                        _id: ObjectId.createFromHexString(body.comment_id)
                    },
                    {
                        $set: {
                            likes
                        }
                    }
                ).then(() => {
                    response.status(200).send({ status: 200 });
                });
            });
        });
    } else {
        likesCollection.findOneAndDelete({
            liker_id: ObjectId.createFromHexString(request.user.id),
            comment_id: ObjectId.createFromHexString(body.comment_id)
        }).then((r) => {
            commentsCollection.findOne({
                _id: ObjectId.createFromHexString(body.comment_id)
            }).then((v) => {
                let likes = v.likes - Math.sign(r.value);

                commentsCollection.updateOne(
                    {
                        _id: ObjectId.createFromHexString(body.comment_id)
                    },
                    {
                        $set: {
                            likes
                        }
                    }
                ).then(() => {
                    response.status(200).send({ status: 200 });
                });
            });
        });
    }
});

/**
 * Put endpoints
 */

app.put("/api/user", authenticateToken, uploadAvatarImage, async (request, response) => {
    const body = request.body;
    if (!body.username || !body.birthdate) {
        return response.status(400).send({ status: 400, error: "username and birthdate are required." });
    }
    const update = {
        role: body.role,
        school: body.school ? body.school.trim().substring(0, 40) : "",
        bio: body.bio ? body.bio.trim().substring(0, 500) : "",
        subject: body.subject ? body.subject.trim().substring(0, 40) : "",
        birthdate: body.birthdate,
        username: body.username.trim().substring(0, 30)
    };
    // Il genere cambia solo se è uno dei valori previsti: senza, resta quello salvato
    if (["male", "female", "other"].includes(body.gender)) update.gender = body.gender;
    // L'immagine cambia solo se viene rimossa o caricata: senza avatar resta com'era
    const avatarFile = request.user.id + '.jpeg';
    if (body.pic_deleted) update.profile_pic_url = "";
    else if (request.avatarJpeg) update.profile_pic_url = avatarFile;

    try {
        // Prima il file, poi il database: profile_pic_url non punta mai a un file mancante
        if (!body.pic_deleted && request.avatarJpeg) {
            await fs.promises.writeFile(path.join(PROFILE_PICS_DIR, avatarFile), request.avatarJpeg);
        }
        await usersCollection.updateOne({ _id: ObjectId.createFromHexString(request.user.id) }, {
            $set: update
        });
    } catch (err) {
        console.error("Aggiornamento del profilo non riuscito:", err);
        return response.status(500).send({ status: 500, error: "Unable to update the profile." });
    }

    if (body.pic_deleted) {
        fs.unlink(path.join(PROFILE_PICS_DIR, avatarFile), () => { });
    }
    response.send({ status: 200 });
});

app.put("/api/notes", authenticateToken, uploadNote.fields([{ name: 'images', maxCount: 10 }, { name: 'videos', maxCount: 5 }, { name: 'documents', maxCount: 5 }]), (request, response) => {
    const body = request.body;
    const dateIso = new Date().toISOString().replace('T', ' ');
    notesCollection.findOne({ _id: ObjectId.createFromHexString(body.note_id) }).then(v => {
        if (request.user.id === v.author_id.toString()) {
            if (body.tags && typeof body.tags === 'string') body.tags = [body.tags];
            notesCollection.updateOne({ _id: ObjectId.createFromHexString(body.note_id) }, {
                $set: {
                    title: body.title.trim().substring(0, 60),
                    subject: body.subject.trim().length <= 0 ? 'other' : body.subject,
                    class: body.school.trim().length <= 0 ? 'other' : body.school,
                    tags: (body.tags && body.tags.length > 0) ? body.tags.slice(0, 5) : [],
                    description: body.description.trim().substring(0, 500),
                    data_last_modified: dateIso.substring(0, dateIso.lastIndexOf('.')),
                    markdown: body.markdown,
                }
            }).then(() => {
                response.send({ status: 200 });
            });
        }
    });
});

/**
 * Delete endpoints
 */

app.delete("/api/notes", authenticateToken, (request, response) => {
    const body = request.body;
    notesCollection.findOne({ _id: ObjectId.createFromHexString(body.note_id) }).then(note => {
        if (request.user.id === note.author_id.toString()) {
            notesCollection.deleteOne({ _id: ObjectId.createFromHexString(body.note_id) });
            ratingsCollection.deleteMany({ note_id: ObjectId.createFromHexString(body.note_id) });
            fs.rmSync('content/' + body.note_id, { recursive: true, force: true });
            commentsCollection.find({ post_id: note._id }).toArray({}).then(comments => {
                comments.map(async (comment) => {
                    if (comment.has_children) {
                        await commentsCollection.deleteOne({ post_id: note._id });
                        await likesCollection.deleteMany({ comment_id: comment._id });
                        const subCommentArray = await commentsCollection.find({ parent_id: comment._id }).toArray({});
                        subCommentArray.map(async (subComment) => {
                            await likesCollection.deleteMany({ comment_id: subComment._id });
                        });
                        await commentsCollection.deleteMany({ parent_id: comment._id });
                    } else {
                        await commentsCollection.deleteOne({ post_id: note._id });
                        await likesCollection.deleteMany({ comment_id: comment._id });
                    }
                });
                response.send({ status: 200 });
            });
        }
    });
});

/**
 * Other
 */

function generateAccessToken(id) {
    return jwt.sign({ id }, process.env.TOKEN_SECRET, { expiresIn: '39000d' });
}

function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (token == null) return res.sendStatus(401);

    jwt.verify(token, process.env.TOKEN_SECRET, (err, user) => {
        if (err) return res.sendStatus(403);
        req.user = user;
        next();
    });
}

function authenticateTokenOptional(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (token == null) {
        next();
        return;
    }

    jwt.verify(token, process.env.TOKEN_SECRET, (err, user) => {
        if (!err)
            req.user = user;
        next();
    });
}

function generateMongoDBId(req, res, next) {
    req.generated_id = new ObjectId();
    next();
}