import { Router } from "express";
import { ObjectId } from "mongodb";
import { notesCollection, commentsCollection, ratingsCollection, likesCollection } from "../db/mongo.js";
import { authenticateToken } from "../middleware/auth.js";

// Valutazioni delle note (1-5 stelle) e like/dislike dei commenti
const router = Router();

router.get("/api/rate/", authenticateToken, (request, response) => {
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

router.post("/api/rate/", authenticateToken, (request, response) => {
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

router.post("/api/like/", authenticateToken, (request, response) => {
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

export default router;
