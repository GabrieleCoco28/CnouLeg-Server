import { Router } from "express";
import fs from "node:fs";
import { ObjectId } from "mongodb";
import { NOTE_TITLE_MAX_LENGTH, SCHOOL_MAX_LENGTH, SUBJECT_MAX_LENGTH } from "../config.js";
import { notesCollection } from "../db/mongo.js";
import { authenticateToken } from "../middleware/auth.js";
import { uploadNoteForm } from "../middleware/uploads.js";
import { renameAttachmentReferences, sanitizeMarkdown, UnsafeMarkdownError } from "../services/markdown-sanitizer.js";
import {
    AttachmentRequestError,
    attachmentFilePath,
    moveAttachments,
    noteDirectory,
    prepareAttachments,
    referenceRenames,
    removeFiles,
    removeTempFiles,
    usedNames,
    validateAttachments,
} from "../services/note-attachments.js";
import { currentTimestamp, deleteNote } from "../services/notes.js";
import { parseObjectId } from "../utils/object-id.js";
import { literalRegex } from "../utils/regex.js";

// Note: ricerca, creazione (con gli allegati), modifica ed eliminazione
const router = Router();

// Le liste (note di un autore, ricerca) non contengono il testo né gli allegati: le card
// non li usano, e la nota intera si legge con ?id=
const LIST_PROJECTION = { markdown: 0, contents: 0 };
const SEARCH_LIMIT = 100;

// Ordinamenti delle liste (parametro sort). Ognuno finisce con _id, così l'ordine è sempre
// lo stesso anche a parità di valori. Le date "YYYY-MM-DD HH:MM:SS" sono in ordine
// cronologico anche in ordine alfabetico. "recent" è l'ordine di sempre: il default.
// "recent" e "oldest" usano la stessa data (ultima modifica, uguale alla pubblicazione per
// le note mai modificate), così uno è esattamente il contrario dell'altro.
const NOTE_SORTS = {
    recent: { data_last_modified: -1, _id: -1 },
    oldest: { data_last_modified: 1, _id: 1 },
    rating: { score: -1, no_of_ratings: -1, _id: -1 },
    // Voto peggiore: prima le note votate, dal punteggio più basso (a parità, quella con
    // più voti, il giudizio più sicuro); in fondo quelle senza voti, che non sono "peggiori"
    worst: { rated: -1, score: 1, no_of_ratings: -1, _id: 1 },
    popular: { no_of_ratings: -1, avg_rating: -1, _id: -1 },
    title: { title: 1, _id: 1 },
};

// Voto ponderato (media bayesiana) per sort=rating: si parte da RATING_PRIOR_VOTES voti
// fittizi da RATING_PRIOR_MEAN stelle, che pesano molto con pochi voti veri e quasi nulla
// con tanti. Così una nota con un solo 5 (3,33) non supera una con 50 voti e media 4,8 (4,64).
const RATING_PRIOR_VOTES = 5;
const RATING_PRIOR_MEAN = 3;
const WEIGHTED_RATING = {
    $divide: [
        { $add: [RATING_PRIOR_VOTES * RATING_PRIOR_MEAN, { $multiply: [{ $ifNull: ["$avg_rating", 0] }, { $ifNull: ["$no_of_ratings", 0] }] }] },
        { $add: [RATING_PRIOR_VOTES, { $ifNull: ["$no_of_ratings", 0] }] }
    ]
};

/** Testo di un filtro: stringa senza spazi iniziali e finali, al massimo max caratteri */
const queryText = (value, max) => (typeof value === "string" ? value.trim().substring(0, max) : "");

/**
 * Lista di note ordinata: filtro, ordinamento (chiave di NOTE_SORTS, già controllata),
 * limite facoltativo. Senza markdown e contents. L'ordine per titolo usa le regole
 * dell'italiano e non distingue maiuscole, minuscole e accenti.
 */
function listNotes(filter, sort, limit) {
    const pipeline = [{ $match: filter }];
    if (sort === "rating" || sort === "worst") {
        pipeline.push({ $set: { score: WEIGHTED_RATING, rated: { $gt: [{ $ifNull: ["$no_of_ratings", 0] }, 0] } } });
    }
    pipeline.push({ $sort: NOTE_SORTS[sort] });
    if (limit) pipeline.push({ $limit: limit });
    pipeline.push({ $project: { ...LIST_PROJECTION, score: 0, rated: 0 } });
    const options = sort === "title" ? { collation: { locale: "it", strength: 1 } } : {};
    return notesCollection.aggregate(pipeline, options).toArray();
}

router.get("/api/notes/", async (request, response) => {
    // Nota intera, con markdown e contents; null (200) se non esiste, 500 se l'id non è valido
    if (request.query.id) {
        try {
            return response.send(await notesCollection.findOne({ _id: new ObjectId(request.query.id) }));
        } catch (err) {
            return response.status(500).send({ status: 500, error: "Unable to load the note." });
        }
    }

    const sort = request.query.sort ?? "recent";
    if (typeof sort !== "string" || !Object.hasOwn(NOTE_SORTS, sort)) {
        return response.status(400).send({
            status: 400,
            error: `Invalid sort: use ${Object.keys(NOTE_SORTS).join(", ")}.`
        });
    }

    let filter, limit;
    if (request.query.user_id) {
        // Un id non valido dà 500, come sempre
        filter = { author_id: new ObjectId(request.query.user_id) };
    } else {
        // Testi cercati alla lettera (literalRegex), con una lunghezza massima
        const text = queryText(request.query.text, NOTE_TITLE_MAX_LENGTH);
        const rating = Number(request.query.rating);
        const tags = [].concat(request.query.tags ?? []).map((tag) => queryText(tag, 50)).filter(Boolean).slice(0, 10);
        const subject = queryText(request.query.subject, SUBJECT_MAX_LENGTH) || "all";
        const school = queryText(request.query.school, SCHOOL_MAX_LENGTH) || "all";

        filter = {
            title: literalRegex(text),
            avg_rating: { $gte: Number.isFinite(rating) ? rating : 0 },
        };
        if (tags.length > 0) filter.tags = { $all: tags.map(literalRegex) };
        if (subject !== "all") filter.subject = literalRegex(subject);
        if (school !== "all") filter.class = literalRegex(school);
        limit = SEARCH_LIMIT;
    }

    try {
        response.send({ notes: await listNotes(filter, sort, limit) });
    } catch (err) {
        console.error("Ricerca delle note non riuscita:", err);
        response.status(500).send({ status: 500, error: "Unable to load the notes." });
    }
});

/** Errore da mostrare al client: lancia AttachmentRequestError, che noteRequest trasforma in risposta */
const fail = (status, error) => { throw new AttachmentRequestError(status, error); };

/**
 * Gestore di una richiesta con i file di una nota nella cartella temporanea: un
 * AttachmentRequestError diventa { status, error }, ogni altro errore un 500 con
 * serverError. In ogni caso, alla fine, i file temporanei vengono cancellati.
 */
const noteRequest = (serverError, handler) => async (request, response) => {
    try {
        await handler(request, response);
    } catch (err) {
        if (err instanceof AttachmentRequestError) {
            response.status(err.status).send({ status: err.status, error: err.message });
        } else {
            console.error(`${request.method} ${request.path}:`, err);
            response.status(500).send({ status: 500, error: serverError });
        }
    } finally {
        await removeTempFiles(request.files);
    }
};

/**
 * Campi di testo di una nota (pubblicazione e modifica), già normalizzati per il
 * salvataggio; markdown ancora da sanitizzare. 400 se mancano titolo o descrizione o
 * se il testo è più corto di 100 caratteri.
 */
function readNoteFields(body) {
    const text = (value) => (typeof value === "string" ? value : "");
    const title = text(body.title).trim();
    const description = text(body.description).trim();
    const markdown = text(body.markdown);
    if (!title || !description) fail(400, "Title and description are required.");
    if (markdown.trim().length < 100) fail(400, "The note text must be at least 100 characters long.");
    return {
        markdown,
        fields: {
            title: title.substring(0, NOTE_TITLE_MAX_LENGTH),
            subject: text(body.subject).trim().substring(0, SUBJECT_MAX_LENGTH) || "other",
            class: text(body.school).trim().substring(0, SCHOOL_MAX_LENGTH) || "other",
            tags: [].concat(body.tags ?? []).filter((tag) => typeof tag === "string").slice(0, 5),
            description: description.substring(0, 500),
        },
    };
}

/** Markdown da salvare: sanitizzato, poi con i riferimenti agli allegati rinominati */
function noteMarkdown(markdown, renames) {
    try {
        return renameAttachmentReferences(sanitizeMarkdown(markdown), renames);
    } catch (err) {
        if (err instanceof UnsafeMarkdownError) {
            fail(400, "The note contains HTML that could not be made safe: remove the raw HTML and try again.");
        }
        throw err;
    }
}

// Pubblica una nota: multipart con i campi di testo e i file nei campi images, videos e
// documents. Tutto viene controllato e preparato prima di scrivere: se qualcosa non va,
// la nota non viene creata e non resta nessun file.
router.post("/api/notes", authenticateToken, uploadNoteForm, noteRequest("Unable to publish the note.", async (request, response) => {
    const { markdown: received, fields } = readNoteFields(request.body);
    validateAttachments(request.files);
    const prepared = await prepareAttachments(request.files, new Set());
    const markdown = noteMarkdown(received, referenceRenames(prepared));
    const contents = prepared.map(({ type, path }) => ({ type, path }));

    const noteId = new ObjectId();
    if (prepared.length > 0) await moveAttachments(noteId, prepared);
    try {
        const now = currentTimestamp();
        await notesCollection.insertOne({
            _id: noteId,
            title: fields.title,
            author_id: ObjectId.createFromHexString(request.user.id),
            subject: fields.subject,
            class: fields.class,
            tags: fields.tags,
            description: fields.description,
            data_upload: now,
            data_last_modified: now,
            avg_rating: 0,
            no_of_ratings: 0,
            markdown,
            contents,
        });
    } catch (err) {
        await fs.promises.rm(noteDirectory(noteId), { recursive: true, force: true });
        throw err;
    }
    // HTTP 200 con status 201 nel corpo, come da sempre
    response.send({ status: 201, id: noteId, contents });
}));

// Modifica una nota dell'utente in un'unica richiesta: campi di testo, file nuovi (images,
// videos, documents) e allegati da eliminare (removed, ripetuto). Si applica tutto o niente:
// i file nuovi entrano nella cartella solo dopo tutti i controlli, quelli eliminati
// vengono cancellati solo dopo che la nota è stata aggiornata.
router.put("/api/notes", authenticateToken, uploadNoteForm, noteRequest("Unable to save the note.", async (request, response) => {
    const noteId = parseObjectId(request.body?.note_id);
    if (!noteId) fail(400, "Invalid note id.");
    const note = await notesCollection.findOne({ _id: noteId });
    if (!note) fail(404, "Note not found.");
    if (note.author_id.toString() !== request.user.id) fail(403, "You can only edit your own notes.");

    const { markdown: received, fields } = readNoteFields(request.body);
    // Un path che non è tra gli allegati (es. già eliminato da un'altra scheda) si ignora
    const removed = new Set([].concat(request.body.removed ?? []).filter((name) => typeof name === "string"));
    const current = note.contents ?? [];
    const kept = current.filter((content) => !removed.has(content.path));
    const deleted = current.filter((content) => removed.has(content.path));
    validateAttachments(request.files, kept);

    // I nomi nuovi evitano anche quelli degli allegati che stanno per essere eliminati
    const prepared = await prepareAttachments(request.files, await usedNames(noteId, current));
    const markdown = noteMarkdown(received, referenceRenames(prepared, kept));
    const contents = [...kept, ...prepared.map(({ type, path }) => ({ type, path }))];

    const moved = prepared.length > 0 ? await moveAttachments(noteId, prepared) : [];
    let result;
    try {
        // Con i contents letti all'inizio: se un'altra richiesta li ha cambiati, non aggiorna
        result = await notesCollection.updateOne(
            { _id: noteId, author_id: note.author_id, contents: note.contents ?? null },
            { $set: { ...fields, markdown, contents, data_last_modified: currentTimestamp() } }
        );
    } catch (err) {
        await removeFiles(moved);
        throw err;
    }
    if (result.matchedCount === 0) {
        await removeFiles(moved);
        fail(409, "The note was changed in the meantime: reload it and try again.");
    }

    // Solo ora, a nota salvata: un errore qui lascia al massimo dei file orfani
    try {
        await removeFiles(deleted.map((content) => attachmentFilePath(noteId, content.path)).filter(Boolean));
    } catch (err) {
        console.error("Allegati eliminati dalla nota ma non dal disco:", err);
    }
    response.send({ status: 200, contents });
}));

// Cerca la nota noteId e controlla che sia dell'utente. Se non lo è risponde 404 o 403
// (con forbiddenError) e restituisce null
async function findOwnNote(response, noteId, userId, forbiddenError) {
    const note = await notesCollection.findOne({ _id: noteId });
    if (!note) {
        response.status(404).send({ status: 404, error: "Note not found." });
        return null;
    }
    if (note.author_id.toString() !== userId) {
        response.status(403).send({ status: 403, error: forbiddenError });
        return null;
    }
    return note;
}

// Elimina una nota dell'utente con valutazioni, commenti (e i loro like) e allegati. Body: { note_id }
router.delete("/api/notes", authenticateToken, async (request, response) => {
    const noteId = parseObjectId(request.body?.note_id);
    if (!noteId) {
        return response.status(400).send({ status: 400, error: "Invalid note id." });
    }

    const note = await findOwnNote(response, noteId, request.user.id, "You can only delete your own notes.");
    if (!note) return;

    await deleteNote(noteId);
    response.send({ status: 200 });
});

export default router;
