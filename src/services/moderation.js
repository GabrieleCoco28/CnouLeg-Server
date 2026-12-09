// Azioni dei moderatori: contenuti segnalabili, regole di gerarchia, eliminazioni,
// blocchi e ruoli. Ogni azione viene scritta nel registro (collezione ModerationLog):
// { actor_id, actor_role, action, target_type, target_id, target_author_id, reason,
//   details, snapshot, created_at }
import { ObjectId } from "mongodb";
import sql from "mssql";
import { commentsCollection, moderationLogCollection, notesCollection, usersCollection } from "../db/mongo.js";
import { deleteUserData } from "./accounts.js";
import { deleteComment, findCommentNoteId } from "./comments.js";
import { deleteNote } from "./notes.js";
import { closeReports } from "./reports.js";
import { activeBan, findAccount, roleName, ROLES } from "./staff.js";
import { verifyPassword } from "../utils/password.js";

/** Errore da mostrare al client come { status, error } */
export class ModerationError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const fail = (status, error) => { throw new ModerationError(status, error); };

/** Profilo pubblico copiato in segnalazioni e registro */
export function profileSnapshot(user) {
    return {
        username: user.username ?? "",
        bio: user.bio ?? "",
        school: user.school ?? "",
        subject: user.subject ?? "",
        profile_pic_url: user.profile_pic_url ?? ""
    };
}

/**
 * Contenuto segnalabile o moderabile: { type, id, authorId, doc, snapshot }, oppure null
 * se non esiste. authorId è l'autore della nota o del commento, o l'utente stesso.
 * snapshot è la copia salvata nella segnalazione: resta anche se il contenuto cambia.
 */
export async function findTarget(type, id) {
    if (type === "note") {
        const note = await notesCollection.findOne({ _id: id });
        if (!note) return null;
        return {
            type, id, authorId: note.author_id, doc: note,
            snapshot: {
                title: note.title ?? "",
                description: note.description ?? "",
                excerpt: (note.markdown ?? "").slice(0, 1000),
                subject: note.subject ?? "",
                class: note.class ?? "",
                tags: note.tags ?? []
            }
        };
    }
    if (type === "comment") {
        const comment = await commentsCollection.findOne({ _id: id });
        if (!comment) return null;
        return {
            type, id, authorId: comment.user_id, doc: comment,
            snapshot: {
                text: comment.text ?? "",
                note_id: await findCommentNoteId(comment),
                parent_id: comment.parent_id ?? null,
                date: comment.date ?? ""
            }
        };
    }
    if (type === "user") {
        const user = await usersCollection.findOne({ _id: id });
        if (!user) return null;
        return { type, id, authorId: user._id, doc: user, snapshot: profileSnapshot(user) };
    }
    return null;
}

/**
 * Regole di gerarchia: nessuno modera sé stesso o i propri contenuti, e si può agire solo
 * su chi ha un ruolo più basso. 403 altrimenti. Restituisce l'account dell'autore
 * (ruolo e blocco), null se le sue credenziali non esistono più.
 */
export async function checkCanModerate(actor, authorId) {
    if (String(authorId) === actor.id) fail(403, "You cannot moderate yourself or your own content.");
    const account = await findAccount(authorId);
    if ((account?.role ?? ROLES.USER) >= actor.role) {
        fail(403, "You can only moderate users with a lower role.");
    }
    return account;
}

/** Password dello staff per le azioni più delicate: 400 se manca, 403 se è sbagliata */
export async function confirmPassword(actor, password) {
    if (typeof password !== "string" || password.length === 0) {
        fail(400, "Confirm this action with your password.");
    }
    const result = await new sql.Request()
        .input("id", sql.VarChar(50), actor.id)
        .query("SELECT hash_password FROM users WHERE _id = @id");
    const account = result.recordset[0];
    if (!account || !(await verifyPassword(password, account.hash_password))) fail(403, "Wrong password.");
}

/** Scrive un'azione nel registro della moderazione */
export async function logAction(actor, action, target, { reason = "", details = null } = {}) {
    await moderationLogCollection.insertOne({
        actor_id: ObjectId.createFromHexString(actor.id),
        actor_role: roleName(actor.role),
        action,
        target_type: target.type,
        target_id: target.id,
        target_author_id: target.authorId ?? null,
        reason,
        details,
        snapshot: target.snapshot ?? null,
        created_at: new Date()
    });
}

/**
 * Elimina un contenuto come moderatore: le segnalazioni aperte su di esso si chiudono
 * come risolte dal moderatore, poi il contenuto viene eliminato con le stesse funzioni
 * usate dagli autori. Un account si elimina tutto (dati in MongoDB, poi credenziali).
 * Le regole (gerarchia, password) le controlla chi chiama.
 */
export async function deleteTarget(actor, target, reason) {
    const resolvedBy = ObjectId.createFromHexString(actor.id);
    const closed = await closeReports(target.type, [target.id], { action: "deleted", resolvedBy });

    if (target.type === "note") {
        await deleteNote(target.id);
    } else if (target.type === "comment") {
        await deleteComment(target.doc);
    } else {
        await deleteUserData(target.id);
        await new sql.Request()
            .input("id", sql.VarChar(50), target.id.toString())
            .query("DELETE FROM users WHERE _id = @id");
    }
    await logAction(actor, `${target.type}_deleted`, target, { reason, details: { reports_closed: closed } });
    return closed;
}

/** Ignora le segnalazioni aperte su un contenuto: 404 se non ce ne sono */
export async function dismissReports(actor, target, reason) {
    const closed = await closeReports(target.type, [target.id], {
        status: "dismissed", action: "none", resolvedBy: ObjectId.createFromHexString(actor.id)
    });
    if (closed === 0) fail(404, "There are no open reports on this content.");
    await logAction(actor, "reports_dismissed", target, { reason, details: { reports_closed: closed } });
    return closed;
}

/**
 * Blocca un account fino a until (PERMANENT_BAN per sempre). Nella stessa UPDATE:
 * il ruolo nello staff si azzera e token_version aumenta, così tutte le sessioni
 * dell'utente smettono subito di valere. Le segnalazioni aperte su di lui si chiudono.
 */
export async function banUser(actor, target, until, reason) {
    const result = await new sql.Request()
        .input("id", sql.VarChar(50), target.id.toString())
        .input("until", sql.DateTime2(0), until)
        .input("reason", sql.NVarChar(500), reason)
        .query(`UPDATE users
                SET banned_until = @until, ban_reason = @reason, staff_role = 0, token_version = token_version + 1
                OUTPUT deleted.staff_role AS previous_role
                WHERE _id = @id`);
    if (result.recordset.length === 0) fail(404, "User not found.");

    const closed = await closeReports("user", [target.id], {
        action: "banned", resolvedBy: ObjectId.createFromHexString(actor.id)
    });
    const ban = activeBan(until, reason);
    await logAction(actor, "user_banned", target, {
        reason,
        details: { ...ban, previous_role: roleName(result.recordset[0].previous_role), reports_closed: closed }
    });
    return ban;
}

/** Sblocca un account: 409 se non è bloccato */
export async function unbanUser(actor, target, reason) {
    const result = await new sql.Request()
        .input("id", sql.VarChar(50), target.id.toString())
        .query(`UPDATE users SET banned_until = NULL, ban_reason = NULL
                OUTPUT deleted.banned_until, deleted.ban_reason
                WHERE _id = @id AND banned_until > SYSUTCDATETIME()`);
    if (result.recordset.length === 0) fail(409, "This user is not suspended.");
    const previous = result.recordset[0];
    await logAction(actor, "user_unbanned", target, {
        reason, details: { previous_ban: activeBan(previous.banned_until, previous.ban_reason) }
    });
}

/** Cambia il ruolo nello staff (solo tra utente e moderatore) */
export async function setRole(actor, target, role, previousRole, reason) {
    await new sql.Request()
        .input("id", sql.VarChar(50), target.id.toString())
        .input("role", sql.TinyInt, role)
        .query("UPDATE users SET staff_role = @role WHERE _id = @id");
    await logAction(actor, "role_changed", target, {
        reason, details: { from: roleName(previousRole), to: roleName(role) }
    });
}
