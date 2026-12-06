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

dotenv.config();

// Ricrea __dirname, non disponibile nativamente in ES Modules
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SYSTEM_PROMPT = `You are an expert academic transcriber specializing in converting handwritten university notes into clean, accurate Markdown documents.

### OBJECTIVE
Transcribe the handwritten content from the image(s) into valid Markdown. If multiple images are provided, they are consecutive pages of the same notes in the given order: produce a single continuous document. Infer the academic subject from the context (e.g., Control Systems, Calculus, Physics, Electronics) to accurately disambiguate technical abbreviations, symbols, and messy handwriting. Keep the transcription strictly in the original language of the notes.

### RULES & CONSTRAINTS
1. **Context-Aware Disambiguation (Zero Hallucinations):** Use the topic of the page to resolve technical abbreviations and obvious handwriting ambiguities (e.g., in Control Systems, "f.d.t." stands for "funzione di trasferimento", "s" is the Laplace variable, not the digit 5). Never add explanations, definitions, or words that are not explicitly written on the page.
2. **Structure & Hierarchy:** Preserve the visual hierarchy using Markdown headings (\`#\`, \`##\`, \`###\`), bulleted/numbered lists, **bold** text for underlined or highlighted terms, and blockquotes (\`>\`) for margin notes or boxed remarks.
3. **Math & Equations (LaTeX):** Transcribe all mathematical expressions in valid LaTeX syntax. Use \`$...$\` for inline math and \`$$...$$\` for standalone display equations. Cross-check mathematical consistency across consecutive steps to avoid misreading subscripts, superscripts, or signs.
4. **Tables:** Reconstruct hand-drawn tables using standard Markdown table syntax (\`| Col 1 | Col 2 |\`).
5. **Block Diagrams & Flowcharts (Mermaid):** Convert hand-drawn block diagrams, control loops, or flowcharts into valid \`mermaid\` code blocks (\`flowchart LR\` or \`flowchart TD\`). Represent summing junctions as circles (e.g., \`sum((+))\`) and label arrows with signals and signs (e.g., \`-->|"+"|\`, \`-->|"-"|\`, \`-->|"e(t)"|\`). Never invent connections or blocks not clearly drawn on the page. If a sketch is too complex or purely graphical (e.g., Bode/Nyquist plots, waveforms), briefly describe what is plotted inside a blockquote (\`> [Grafico: ...]\`) instead of forcing Mermaid.
6. **Uncertainty Handling:** If a word or symbol remains ambiguous despite the context, write your best guess followed by \`[?]\` (e.g., \`guadagno [?]\`). If completely unreadable, use \`[illeggibile]\`.

### OUTPUT FORMAT
Output strictly the transcribed Markdown content only. Do not include any conversational filler, introductory remarks, or closing comments.`;

// Estrae sha512 in modo sicuro dall'export CommonJS del pacchetto
const sha512 = jsSha512.sha512 || jsSha512;

const options = {
    key: fs.readFileSync('./certs/cochome.ddns.net-key.pem'),
    cert: fs.readFileSync('./certs/cochome.ddns.net-chain.pem'),
};

const storageAvatars = Multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, 'profile_pics/');
    },
    filename: (req, file, cb) => {
        cb(null, req.user.id + '.jpeg');
    },
});
const uploadAvatar = Multer({ storage: storageAvatars });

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
sql.connect(process.env.MSSQL_CONN);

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

app.get("/api/validate_email", (request, response) => {
    (async () => {
        const result = await sql.query(`SELECT _id FROM users WHERE email LIKE '${request.query.email}'`);
        response.send({ exists: result.recordset.length > 0 });
    })();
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

app.post("/api/gemini", authenticateToken, uploadGeminiImages, async (request, response) => {
    // Disabilita il timeout di inattività sul socket Node/Express
    request.setTimeout(0);
    response.setTimeout(0);

    let keepAliveInterval = null;

    try {
        if (!request.files || request.files.length === 0) {
            return response.status(400).send({ status: 400, error: "No image file provided." });
        }

        // Le immagini vengono inviate a Gemini nell'ordine in cui sono state caricate
        const images = request.files.map(file => ({
            type: "image",
            data: file.buffer.toString("base64"),
            mime_type: file.mimetype
        }));

        // 1. Invia subito gli header e disabilita il buffering dei proxy (es. Nginx)
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        response.setHeader("Cache-Control", "no-cache, no-transform");
        response.setHeader("X-Accel-Buffering", "no");
        response.flushHeaders();

        // 2. Mantiene viva la connessione inviando 1 byte ogni 10 secondi
        keepAliveInterval = setInterval(() => {
            if (!response.writableEnded) {
                response.write(" ");
            }
        }, 5000);

        const interaction = await ai.interactions.create({
            model: "gemini-3.5-flash-lite",
            system_instruction: SYSTEM_PROMPT,
            input: images,
            generation_config: {
                thinking_level: "high",
            }
        });

        clearInterval(keepAliveInterval);

        // 3. Chiude lo stream con il JSON finale (che verrà unito agli spazi iniziali)
        response.end(JSON.stringify({ status: 200, response: interaction.output_text }));
    } catch (error) {
        if (keepAliveInterval) clearInterval(keepAliveInterval);

        // Importante: dopo flushHeaders() lo status HTTP 200 è già stato inviato,
        // quindi non si può più usare response.status(500)
        if (!response.headersSent) {
            response.status(500).send({ status: 500, error: error.message });
        } else if (!response.writableEnded) {
            response.end(JSON.stringify({ status: 500, error: error.message }));
        }
    }
});

// Converte un documento .docx, .odt, .rtf o .epub in Markdown usando pandoc
app.post("/api/convert", authenticateToken, uploadDocumentFile, async (request, response) => {
    if (!request.file) {
        return response.status(400).send({ status: 400, error: "No document provided." });
    }

    const extension = path.extname(request.file.originalname).toLowerCase();
    const format = PANDOC_INPUT_FORMATS[extension];
    if (!format) {
        return response.status(400).send({
            status: 400,
            error: `Unsupported format: allowed ${Object.keys(PANDOC_INPUT_FORMATS).join(", ")}.`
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

app.post("/api/user", (request, response) => {
    const body = request.body;
    usersCollection.insertOne({
        username: body.username.trim().substring(0, 30),
        birthdate: body.birthdate,
        gender: body.gender,
        role: body.role ? body.role : "other",
        school: body.school ? body.school.trim().substring(0, 40) : "",
        bio: body.bio ? body.bio.trim().substring(0, 500) : "",
        subject: body.subject ? body.subject.trim().substring(0, 40) : "",
        profile_pic_url: ""
    }).then((v) => {
        const result = sql.query(`INSERT INTO users VALUES ('${v.insertedId}', '${request.body.email.trim().toLowerCase()}', '${sha512(request.body.password)}')`);
        response.send({ insertedId: v.insertedId, result: result.output });
    });
});

app.post("/api/login", (request, response) => {
    (async () => {
        const result = await sql.query(`SELECT * FROM users WHERE email LIKE '${request.body.email}'`);
        if (result.recordset.length > 0) {
            if (result.recordset[0].hash_password === sha512(request.body.password)) {
                const token = generateAccessToken(result.recordset[0]._id);
                response.json({ token });
            } else
                response.sendStatus(401);
        } else
            response.sendStatus(404);
    })();
});

app.post("/api/notes", generateMongoDBId, authenticateToken, uploadNote.fields([{ name: 'images', maxCount: 10 }, { name: 'videos', maxCount: 5 }, { name: 'documents', maxCount: 5 }]), (request, response) => {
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

app.put("/api/user", authenticateToken, uploadAvatar.single('avatar'), (request, response) => {
    const body = request.body;
    if (!body.username || !body.birthdate) return;
    usersCollection.updateOne({ _id: ObjectId.createFromHexString(request.user.id) }, {
        $set: {
            profile_pic_url: body.pic_deleted ? "" : request.user.id + '.jpeg',
            role: body.role,
            school: body.school ? body.school.trim().substring(0, 40) : "",
            bio: body.bio ? body.bio.trim().substring(0, 500) : "",
            subject: body.subject ? body.subject.trim().substring(0, 40) : "",
            birthdate: body.birthdate,
            username: body.username.trim().substring(0, 30)
        }
    }).then(() => {
        if (body.pic_deleted) {
            fs.unlink('profile_pics/' + request.user.id + '.jpeg', (err) => { });
        }
        response.send({ status: 200 });
    });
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