import { Router } from "express";
import { ObjectId } from "mongodb";
import { notesCollection } from "../db/mongo.js";
import { authenticateToken } from "../middleware/auth.js";
import { generateMongoDBId, uploadNoteFiles, compressNoteImages } from "../middleware/uploads.js";
import { sanitizeNoteMarkdown } from "../middleware/sanitize-markdown.js";
import { deleteNote } from "../services/notes.js";
import { parseObjectId } from "../utils/object-id.js";

// Note: ricerca, creazione (con gli allegati), modifica ed eliminazione
const router = Router();

router.get("/api/notes/", (request, response) => {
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

router.post("/api/notes", generateMongoDBId, authenticateToken, uploadNoteFiles, sanitizeNoteMarkdown, compressNoteImages, (request, response) => {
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

router.put("/api/notes", authenticateToken, uploadNoteFiles, sanitizeNoteMarkdown, (request, response) => {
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

// Elimina una nota dell'utente con valutazioni, commenti (e i loro like) e allegati. Body: { note_id }
router.delete("/api/notes", authenticateToken, async (request, response) => {
    const noteId = parseObjectId(request.body?.note_id);
    if (!noteId) {
        return response.status(400).send({ status: 400, error: "Invalid note id." });
    }

    const note = await notesCollection.findOne({ _id: noteId });
    if (!note) {
        return response.status(404).send({ status: 404, error: "Note not found." });
    }
    if (note.author_id.toString() !== request.user.id) {
        return response.status(403).send({ status: 403, error: "You can only delete your own notes." });
    }

    await deleteNote(noteId);
    response.send({ status: 200 });
});

export default router;
