import { Router } from "express";
import { ObjectId } from "mongodb";
import { commentsCollection } from "../db/mongo.js";
import { authenticateToken, authenticateTokenOptional } from "../middleware/auth.js";

// Commenti delle note e risposte ai commenti
const router = Router();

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

export default router;
