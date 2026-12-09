// Segnalazioni (collezione Reports): chiusura quando il contenuto segnalato viene
// eliminato o gestito da un moderatore, e pulizia quando chi ha segnalato elimina l'account.
//
// Una segnalazione: { target_type: "note" | "comment" | "user", target_id, target_author_id,
// reporter_id, reason, details, snapshot, status: "open" | "resolved" | "dismissed",
// created_at, resolved_at, resolved_by, action }
// Le segnalazioni chiuse vengono cancellate da MongoDB 180 giorni dopo resolved_at (indice
// TTL in db/mongo.js); quelle aperte restano finché qualcuno non le chiude.
import { reportsCollection } from "../db/mongo.js";

export const REPORT_TARGETS = ["note", "comment", "user"];
export const REPORT_REASONS = ["spam", "offensive", "inappropriate", "copyright", "misinformation", "other"];

/**
 * Chiude le segnalazioni aperte sui contenuti indicati (tutti dello stesso tipo).
 * status: "resolved" o "dismissed"; action: cosa è successo al contenuto
 * ("target_deleted" se l'ha eliminato l'autore, "deleted", "banned", "none");
 * resolvedBy: il moderatore, null se la chiusura è automatica.
 * Restituisce il numero di segnalazioni chiuse.
 */
export async function closeReports(targetType, targetIds, { status = "resolved", action = "target_deleted", resolvedBy = null } = {}) {
    if (targetIds.length === 0) return 0;
    const { modifiedCount } = await reportsCollection.updateMany(
        { target_type: targetType, target_id: { $in: targetIds }, status: "open" },
        { $set: { status, action, resolved_at: new Date(), resolved_by: resolvedBy } }
    );
    return modifiedCount;
}

/** Elimina tutte le segnalazioni fatte da un utente (eliminazione dell'account) */
export async function deleteReportsBy(userId) {
    const { deletedCount } = await reportsCollection.deleteMany({ reporter_id: userId });
    return deletedCount;
}
