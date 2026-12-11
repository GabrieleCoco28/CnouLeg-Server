import { Router } from "express";
import fs from "node:fs";
import { ObjectId } from "mongodb";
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

// Note: ricerca, creazione (con gli allegati), modifica ed eliminazione
const router = Router();

// Le liste (note di un autore, ricerca) non contengono il testo né gli allegati: le card
// non li usano, e la nota intera si legge con ?id=
const LIST_PROJECTION = { markdown: 0, contents: 0 };

router.get("/api/notes/", (request, response) => {
    const text = request.query.text ? request.query.text.trim() : "";
    const rating = request.query.rating ? +request.query.rating : 0;
    const tags = request.query.tags ? request.query.tags : [];
    const subject = request.query.subject ? request.query.subject.trim() : "all";
    const school = request.query.school ? request.query.school.trim() : "all";
    if (request.query.id) {
        notesCollection.findOne({ _id: new ObjectId(request.query.id) }).then(v => response.send(v));
    } else if (request.query.user_id) {
        notesCollection.find({ author_id: new ObjectId(request.query.user_id) }).project(LIST_PROJECTION).sort({ data_last_modified: -1 }).toArray().then((value) => {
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
        notesCollection.find(condition).project(LIST_PROJECTION).sort({ data_last_modified: -1 }).limit(100).toArray().then((value) => {
            response.send({ notes: value });
        });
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
            title: title.substring(0, 60),
            subject: text(body.subject).trim() || "other",
            class: text(body.school).trim() || "other",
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
