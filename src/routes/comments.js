import { Router } from "express";
import { ObjectId } from "mongodb";
import { COMMENT_MAX_LENGTH } from "../config.js";
import { commentsCollection, notesCollection } from "../db/mongo.js";
import { authenticateToken, authenticateTokenOptional } from "../middleware/auth.js";
import { deleteComment, findCommentNoteId } from "../services/comments.js";
import { currentTimestamp } from "../services/notes.js";
import { parseObjectId } from "../utils/object-id.js";

// Commenti delle note e risposte ai commenti
const router = Router();

// L'utente è l'autore della nota a cui appartiene il commento?
async function isNoteAuthor(comment, userId) {
    const noteId = await findCommentNoteId(comment);
    if (!noteId) return false;
    const note = await notesCollection.findOne({ _id: noteId }, { projection: { author_id: 1 } });
    return note?.author_id.toString() === userId;
}

const badRequest = (response, error) => response.status(400).send({ status: 400, error });
const notFound = (response, error) => response.status(404).send({ status: 404, error });

// Commenti di una nota (?post_id=, dal più recente) o risposte a un commento (?parent_id=,
// dalla più vecchia, come le mostra il client). Con un token valido ogni commento ha anche
// user_like: il like dell'utente (1, -1 o 0)
router.get("/api/comments/", authenticateTokenOptional, async (request, response) => {
    const { post_id, parent_id } = request.query;
    const [field, raw, order] = post_id ? ["post_id", post_id, -1] : parent_id ? ["parent_id", parent_id, 1] : [];
    if (!field) return badRequest(response, "Send post_id (comments on a note) or parent_id (replies).");
    const id = parseObjectId(raw);
    if (!id) return badRequest(response, field === "post_id" ? "Invalid note id." : "Invalid comment id.");

    const pipeline = [{ $match: { [field]: id } }, { $sort: { date: order, _id: order } }];
    if (request.user) {
        // Solo il like dell'utente, cercato con l'indice (comment_id, liker_id)
        pipeline.push(
            {
                $lookup: {
                    from: "Likes", localField: "_id", foreignField: "comment_id", as: "user_like",
                    pipeline: [{ $match: { liker_id: parseObjectId(request.user.id) } }, { $project: { _id: 0, value: 1 } }]
                }
            },
            { $set: { user_like: { $ifNull: [{ $first: "$user_like.value" }, 0] } } }
        );
    }
    try {
        response.send({ comments: await commentsCollection.aggregate(pipeline).toArray() });
    } catch (err) {
        console.error("Caricamento dei commenti non riuscito:", err);
        response.status(500).send({ status: 500, error: "Unable to load the comments." });
    }
});

// Pubblica un commento. Body: { text, post_id } per un commento alla nota, oppure
// { text, parent_id } per una risposta a un commento principale (le risposte hanno un
// solo livello e post_id null). Il documento salvato contiene solo i campi previsti:
// qualsiasi altro campo del corpo viene ignorato.
router.post("/api/comments", authenticateToken, async (request, response) => {
    const body = request.body ?? {};
    const text = typeof body.text === "string" ? body.text.trim().substring(0, COMMENT_MAX_LENGTH) : "";
    if (!text) return badRequest(response, "The comment text is required.");

    const hasPost = body.post_id != null && body.post_id !== "";
    const hasParent = body.parent_id != null && body.parent_id !== "";
    if (hasPost === hasParent) {
        return badRequest(response, "Send either post_id (a comment on a note) or parent_id (a reply).");
    }
    const postId = hasPost ? parseObjectId(body.post_id) : null;
    const parentId = hasParent ? parseObjectId(body.parent_id) : null;
    if (hasPost && !postId) return badRequest(response, "Invalid note id.");
    if (hasParent && !parentId) return badRequest(response, "Invalid comment id.");

    try {
        if (postId && !(await notesCollection.findOne({ _id: postId }, { projection: { _id: 1 } }))) {
            return notFound(response, "Note not found.");
        }
        if (parentId) {
            const parent = await commentsCollection.findOne({ _id: parentId }, { projection: { parent_id: 1 } });
            if (!parent) return notFound(response, "Comment not found.");
            if (parent.parent_id) return badRequest(response, "You can only reply to a top-level comment.");
        }

        const comment = {
            text,
            post_id: postId,
            parent_id: parentId,
            user_id: ObjectId.createFromHexString(request.user.id),
            likes: 0,
            date: currentTimestamp(),
            has_children: false
        };
        const { insertedId } = await commentsCollection.insertOne(comment);
        // Dopo l'inserimento: il commento principale risulta con risposte solo se ne ha davvero
        if (parentId) {
            await commentsCollection.updateOne({ _id: parentId }, { $set: { has_children: true } });
        }
        response.send({ insertedId, uploadDate: comment.date });
    } catch (err) {
        console.error("Pubblicazione del commento non riuscita:", err);
        response.status(500).send({ status: 500, error: "Unable to publish the comment." });
    }
});

// Elimina un commento: un commento principale insieme a tutte le sue risposte, una risposta
// da sola. Può farlo chi ha scritto il commento o l'autore della nota. Body: { comment_id }
router.delete("/api/comments", authenticateToken, async (request, response) => {
    const commentId = parseObjectId(request.body?.comment_id);
    if (!commentId) {
        return response.status(400).send({ status: 400, error: "Invalid comment id." });
    }

    const comment = await commentsCollection.findOne({ _id: commentId });
    if (!comment) {
        return response.status(404).send({ status: 404, error: "Comment not found." });
    }
    if (comment.user_id.toString() !== request.user.id && !(await isNoteAuthor(comment, request.user.id))) {
        return response.status(403).send({
            status: 403,
            error: "You can only delete your own comments or comments on your notes."
        });
    }

    const deleted = await deleteComment(comment);
    response.send({ status: 200, deleted });
});

export default router;
