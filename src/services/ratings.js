// Totali salvati nelle note (avg_rating, no_of_ratings) e nei commenti (likes), ricalcolati
// ogni volta dai voti e dai like presenti: restano giusti anche dopo un errore a metà o
// ripetendo un'operazione, e non accumulano errori di arrotondamento.
import { commentsCollection, likesCollection, notesCollection, ratingsCollection } from "../db/mongo.js";

/**
 * Ricalcola media e numero di voti delle note indicate (ObjectId).
 * Restituisce una Map id (stringa) -> { avg_rating, no_of_ratings }.
 */
export async function refreshNoteRatings(noteIds) {
    const totals = new Map(noteIds.map((id) => [id.toString(), { avg_rating: 0, no_of_ratings: 0 }]));
    if (noteIds.length === 0) return totals;
    const stats = await ratingsCollection.aggregate([
        { $match: { note_id: { $in: noteIds } } },
        { $group: { _id: "$note_id", avg_rating: { $avg: "$rating" }, no_of_ratings: { $sum: 1 } } }
    ]).toArray();
    for (const { _id, avg_rating, no_of_ratings } of stats) totals.set(_id.toString(), { avg_rating, no_of_ratings });
    await notesCollection.bulkWrite(noteIds.map((id) => ({
        updateOne: { filter: { _id: id }, update: { $set: totals.get(id.toString()) } }
    })));
    return totals;
}

/**
 * Ricalcola il totale dei like (somma di +1 e -1) dei commenti indicati (ObjectId).
 * Restituisce una Map id (stringa) -> likes.
 */
export async function refreshCommentLikes(commentIds) {
    const totals = new Map(commentIds.map((id) => [id.toString(), 0]));
    if (commentIds.length === 0) return totals;
    const sums = await likesCollection.aggregate([
        { $match: { comment_id: { $in: commentIds } } },
        { $group: { _id: "$comment_id", likes: { $sum: "$value" } } }
    ]).toArray();
    for (const { _id, likes } of sums) totals.set(_id.toString(), likes);
    await commentsCollection.bulkWrite(commentIds.map((id) => ({
        updateOne: { filter: { _id: id }, update: { $set: { likes: totals.get(id.toString()) } } }
    })));
    return totals;
}
