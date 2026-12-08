import { Router } from "express";
import { ObjectId } from "mongodb";
import { commentsCollection, notesCollection } from "../db/mongo.js";
import { authenticateToken, authenticateTokenOptional } from "../middleware/auth.js";
import { deleteComment, findCommentNoteId } from "../services/comments.js";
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

router.post("/api/comments", authenticateToken, (request, response) => {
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
