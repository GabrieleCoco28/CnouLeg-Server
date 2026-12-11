import { Router } from "express";
import { ObjectId } from "mongodb";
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

router.get("/api/comments/", authenticateTokenOptional, (request, response) => {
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

const badRequest = (response, error) => response.status(400).send({ status: 400, error });
const notFound = (response, error) => response.status(404).send({ status: 404, error });

// Pubblica un commento. Body: { text, post_id } per un commento alla nota, oppure
// { text, parent_id } per una risposta a un commento principale (le risposte hanno un
// solo livello e post_id null). Il documento salvato contiene solo i campi previsti:
// qualsiasi altro campo del corpo viene ignorato.
router.post("/api/comments", authenticateToken, async (request, response) => {
    const body = request.body ?? {};
    const text = typeof body.text === "string" ? body.text.trim().substring(0, 500) : "";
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
