import { Router } from "express";
import { commentsCollection, likesCollection, notesCollection, ratingsCollection } from "../db/mongo.js";
import { authenticateToken } from "../middleware/auth.js";
import { refreshCommentLikes, refreshNoteRatings } from "../services/ratings.js";
import { parseObjectId } from "../utils/object-id.js";

// Valutazioni delle note (1-5 stelle) e like/dislike dei commenti.
// Un utente ha al massimo un voto per nota e un like per commento (indici univoci in
// db/mongo.js); i totali di note e commenti si ricalcolano da voti e like (services/ratings.js).
const router = Router();

const fail = (response, status, error) => response.status(status).send({ status, error });

/** Gestore async con un 500 JSON per gli errori imprevisti */
const handle = (serverError, handler) => async (request, response) => {
    try {
        await handler(request, response);
    } catch (err) {
        console.error(`${request.method} ${request.path}:`, err);
        if (!response.headersSent) fail(response, 500, serverError);
    }
};

// Voto dell'utente a una nota: { _id, note_id, user_id, rating }. 404 con corpo vuoto se
// non l'ha ancora votata (per il client non è un errore)
router.get("/api/rate/", authenticateToken, handle("Unable to load the rating.", async (request, response) => {
    const noteId = parseObjectId(request.query.note_id);
    if (!noteId) return fail(response, 400, "Invalid note id.");
    const rating = await ratingsCollection.findOne({ note_id: noteId, user_id: parseObjectId(request.user.id) });
    if (rating) response.send(rating);
    else response.status(404).end();
}));

// Vota una nota da 1 a 5, o toglie il voto con 0. Body: { note_id, rating }.
// Risponde con la nuova media e il numero di voti della nota
router.post("/api/rate/", authenticateToken, handle("Unable to save the rating.", async (request, response) => {
    const noteId = parseObjectId(request.body?.note_id);
    const value = request.body?.rating;
    if (!noteId) return fail(response, 400, "Invalid note id.");
    if (!Number.isInteger(value) || value < 0 || value > 5) {
        return fail(response, 400, "The rating must be an integer from 1 to 5, or 0 to remove it.");
    }
    if (!(await notesCollection.findOne({ _id: noteId }, { projection: { _id: 1 } }))) {
        return fail(response, 404, "Note not found.");
    }

    const filter = { note_id: noteId, user_id: parseObjectId(request.user.id) };
    if (value > 0) await ratingsCollection.updateOne(filter, { $set: { rating: value } }, { upsert: true });
    else await ratingsCollection.deleteOne(filter);

    const { avg_rating, no_of_ratings } = (await refreshNoteRatings([noteId])).get(noteId.toString());
    response.send({ rating: avg_rating, numberOfRatings: no_of_ratings });
}));

// Like (+1), dislike (-1) o nessuno dei due (0) a un commento. Body: { comment_id, value };
// conta solo il segno di value
router.post("/api/like/", authenticateToken, handle("Unable to save the like.", async (request, response) => {
    const commentId = parseObjectId(request.body?.comment_id);
    const raw = request.body?.value;
    if (!commentId) return fail(response, 400, "Invalid comment id.");
    if (typeof raw !== "number" || Number.isNaN(raw)) {
        return fail(response, 400, "The value must be 1 (like), -1 (dislike) or 0 (remove).");
    }
    const value = Math.sign(raw) || 0;
    if (!(await commentsCollection.findOne({ _id: commentId }, { projection: { _id: 1 } }))) {
        return fail(response, 404, "Comment not found.");
    }

    const filter = { comment_id: commentId, liker_id: parseObjectId(request.user.id) };
    if (value !== 0) await likesCollection.updateOne(filter, { $set: { value } }, { upsert: true });
    else await likesCollection.deleteOne(filter);

    await refreshCommentLikes([commentId]);
    response.send({ status: 200 });
}));

export default router;
