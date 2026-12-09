// Eliminazione dei commenti, usata da DELETE /api/comments, DELETE /api/notes e DELETE /api/user.
// I commenti hanno un solo livello di risposte: un commento principale ha post_id = nota,
// una risposta ha post_id null e parent_id = commento principale.
import { commentsCollection, likesCollection } from "../db/mongo.js";
import { closeReports } from "./reports.js";

/**
 * Cancella i commenti che soddisfano il filtro insieme ai loro like, e chiude le
 * segnalazioni aperte su di essi.
 * Prima i like: se l'operazione si interrompe a metà, i commenti restano e
 * l'eliminazione si può ripetere senza lasciare like orfani.
 * Restituisce il numero di commenti cancellati.
 */
async function deleteCommentsWithLikes(filter) {
    const ids = await commentsCollection.distinct("_id", filter);
    if (ids.length === 0) return 0;
    await likesCollection.deleteMany({ comment_id: { $in: ids } });
    const { deletedCount } = await commentsCollection.deleteMany({ _id: { $in: ids } });
    // Dopo: se si interrompe prima, ripetendo l'eliminazione le segnalazioni si chiudono
    await closeReports("comment", ids);
    return deletedCount;
}

/**
 * Elimina un commento. Un commento principale porta con sé tutte le sue risposte;
 * una risposta viene eliminata da sola e, se era l'ultima, il commento principale
 * torna a non avere risposte (has_children: false).
 */
export async function deleteComment(comment) {
    if (!comment.parent_id) {
        return deleteCommentsWithLikes({ $or: [{ _id: comment._id }, { parent_id: comment._id }] });
    }

    const deleted = await deleteCommentsWithLikes({ _id: comment._id });
    const remainingReplies = await commentsCollection.countDocuments({ parent_id: comment.parent_id }, { limit: 1 });
    if (remainingReplies === 0) {
        await commentsCollection.updateOne({ _id: comment.parent_id }, { $set: { has_children: false } });
    }
    return deleted;
}

/** Id della nota a cui appartiene un commento: le risposte lo prendono dal commento principale */
export async function findCommentNoteId(comment) {
    if (!comment.parent_id) return comment.post_id;
    const parent = await commentsCollection.findOne({ _id: comment.parent_id }, { projection: { post_id: 1 } });
    return parent?.post_id ?? null;
}

/** Elimina tutti i commenti di una nota (principali e risposte) con i loro like */
export async function deleteNoteComments(noteId) {
    const topLevelIds = await commentsCollection.distinct("_id", { post_id: noteId });
    return deleteCommentsWithLikes({ $or: [{ post_id: noteId }, { parent_id: { $in: topLevelIds } }] });
}

/**
 * Elimina tutti i commenti scritti da un utente, sulle note di chiunque, con i loro like.
 * Come DELETE /api/comments: un suo commento principale porta con sé tutte le risposte
 * (anche quelle degli altri), una sua risposta viene eliminata da sola e il commento a
 * cui rispondeva torna a non avere risposte, se era l'ultima.
 * Restituisce il numero di commenti cancellati.
 */
export async function deleteUserComments(userId) {
    const topLevelIds = await commentsCollection.distinct("_id", { user_id: userId, parent_id: null });
    let deleted = await deleteCommentsWithLikes({
        $or: [{ _id: { $in: topLevelIds } }, { parent_id: { $in: topLevelIds } }]
    });

    const parentIds = await commentsCollection.distinct("parent_id", { user_id: userId, parent_id: { $ne: null } });
    deleted += await deleteCommentsWithLikes({ user_id: userId });

    const stillAnswered = new Set(
        (await commentsCollection.distinct("parent_id", { parent_id: { $in: parentIds } })).map(String)
    );
    const unanswered = parentIds.filter(id => !stillAnswered.has(id.toString()));
    if (unanswered.length > 0) {
        await commentsCollection.updateMany({ _id: { $in: unanswered } }, { $set: { has_children: false } });
    }
    return deleted;
}
