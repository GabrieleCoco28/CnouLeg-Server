// Eliminazione di un account: tutti i dati dell'utente in MongoDB e sul disco.
// La riga con le credenziali in MSSQL la cancella la route, per ultima (vedi DELETE /api/user).
import fs from "node:fs";
import path from "node:path";
import { PROFILE_PICS_DIR } from "../config.js";
import { commentsCollection, likesCollection, notesCollection, ratingsCollection, usersCollection } from "../db/mongo.js";
import { deleteUserComments } from "./comments.js";
import { deleteNote } from "./notes.js";
import { closeReports, deleteReportsBy } from "./reports.js";
import { resolveWithin } from "../utils/paths.js";

/**
 * Elimina i like dati dall'utente e ricalcola il totale dei commenti che li avevano
 * ricevuti, dai like rimasti: il totale torna giusto anche ripetendo l'operazione.
 */
async function deleteUserLikes(userId) {
    const commentIds = await likesCollection.distinct("comment_id", { liker_id: userId });
    const { deletedCount } = await likesCollection.deleteMany({ liker_id: userId });
    if (commentIds.length === 0) return deletedCount;

    const totals = await likesCollection.aggregate([
        { $match: { comment_id: { $in: commentIds } } },
        { $group: { _id: "$comment_id", likes: { $sum: "$value" } } }
    ]).toArray();
    const likesById = new Map(totals.map(t => [t._id.toString(), t.likes]));
    await commentsCollection.bulkWrite(commentIds.map(id => ({
        updateOne: { filter: { _id: id }, update: { $set: { likes: likesById.get(id.toString()) ?? 0 } } }
    })));
    return deletedCount;
}

/**
 * Elimina le valutazioni date dall'utente e ricalcola media e numero di valutazioni
 * delle note che le avevano ricevute, da quelle rimaste.
 */
async function deleteUserRatings(userId) {
    const noteIds = await ratingsCollection.distinct("note_id", { user_id: userId });
    const { deletedCount } = await ratingsCollection.deleteMany({ user_id: userId });
    if (noteIds.length === 0) return deletedCount;

    const stats = await ratingsCollection.aggregate([
        { $match: { note_id: { $in: noteIds } } },
        { $group: { _id: "$note_id", avg_rating: { $avg: "$rating" }, no_of_ratings: { $sum: 1 } } }
    ]).toArray();
    const statsById = new Map(stats.map(s => [s._id.toString(), s]));
    await notesCollection.bulkWrite(noteIds.map(id => {
        const s = statsById.get(id.toString());
        return {
            updateOne: {
                filter: { _id: id },
                update: { $set: { avg_rating: s?.avg_rating ?? 0, no_of_ratings: s?.no_of_ratings ?? 0 } }
            }
        };
    }));
    return deletedCount;
}

/**
 * Elimina da MongoDB e dal disco tutto ciò che appartiene all'utente:
 * - le sue note, con valutazioni, commenti (e i loro like) e allegati;
 * - i suoi commenti sulle note degli altri (un commento principale con le sue risposte);
 * - i like e le valutazioni che ha dato, ricalcolando i totali di commenti e note;
 * - l'immagine del profilo e il profilo;
 * - le segnalazioni che ha fatto (quelle sui suoi contenuti e su di lui vengono chiuse).
 * Ogni passaggio si può ripetere: se l'operazione si interrompe, basta richiamarla.
 * Restituisce quanti elementi sono stati cancellati.
 */
export async function deleteUserData(userId) {
    const noteIds = await notesCollection.distinct("_id", { author_id: userId });
    for (const noteId of noteIds) {
        await deleteNote(noteId);
    }

    const comments = await deleteUserComments(userId);
    const likes = await deleteUserLikes(userId);
    const ratings = await deleteUserRatings(userId);

    // L'immagine salvata nel profilo e, per sicurezza, quella col nome standard (<id>.jpeg)
    const user = await usersCollection.findOne({ _id: userId }, { projection: { profile_pic_url: 1 } });
    const pictures = new Set([`${userId.toHexString()}.jpeg`, user?.profile_pic_url].filter(Boolean));
    for (const name of pictures) {
        const picture = resolveWithin(PROFILE_PICS_DIR, name);
        if (picture) await fs.promises.rm(picture, { force: true });
    }
    await usersCollection.deleteOne({ _id: userId });

    // Le segnalazioni sull'utente si chiudono, quelle che ha fatto lui si eliminano
    await closeReports("user", [userId]);
    const reports = await deleteReportsBy(userId);

    return { notes: noteIds.length, comments, likes, ratings, reports };
}
