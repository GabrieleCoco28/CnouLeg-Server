// Eliminazione di un account: tutti i dati dell'utente in MongoDB e sul disco.
// La riga con le credenziali in MSSQL la cancella la route, per ultima (vedi DELETE /api/user).
import { likesCollection, notesCollection, ratingsCollection, usersCollection } from "../db/mongo.js";
import { removeAvatar, userAvatarNames } from "./avatars.js";
import { deleteUserComments } from "./comments.js";
import { deleteNote } from "./notes.js";
import { refreshCommentLikes, refreshNoteRatings } from "./ratings.js";
import { closeReports, deleteReportsBy } from "./reports.js";

/** Elimina i like dati dall'utente e ricalcola il totale dei commenti che li avevano ricevuti */
async function deleteUserLikes(userId) {
    const commentIds = await likesCollection.distinct("comment_id", { liker_id: userId });
    const { deletedCount } = await likesCollection.deleteMany({ liker_id: userId });
    await refreshCommentLikes(commentIds);
    return deletedCount;
}

/** Elimina i voti dati dall'utente e ricalcola media e numero di voti delle note votate */
async function deleteUserRatings(userId) {
    const noteIds = await ratingsCollection.distinct("note_id", { user_id: userId });
    const { deletedCount } = await ratingsCollection.deleteMany({ user_id: userId });
    await refreshNoteRatings(noteIds);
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

    // L'immagine salvata nel profilo e tutte le altre dell'utente (<id>.jpeg e <id>-*.jpeg),
    // anche quelle rimaste orfane
    const user = await usersCollection.findOne({ _id: userId }, { projection: { profile_pic_url: 1 } });
    const pictures = new Set([...await userAvatarNames(userId.toHexString()), user?.profile_pic_url].filter(Boolean));
    for (const name of pictures) {
        await removeAvatar(name);
    }
    await usersCollection.deleteOne({ _id: userId });

    // Le segnalazioni sull'utente si chiudono, quelle che ha fatto lui si eliminano
    await closeReports("user", [userId]);
    const reports = await deleteReportsBy(userId);

    return { notes: noteIds.length, comments, likes, ratings, reports };
}
