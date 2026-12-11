import { Router } from "express";
import sql from "mssql";
import {
    commentsCollection,
    moderationLogCollection,
    notesCollection,
    reportsCollection,
    usersCollection,
} from "../db/mongo.js";
import { authenticateToken, requireRole } from "../middleware/auth.js";
import {
    banUser,
    checkCanModerate,
    confirmPassword,
    deleteTarget,
    dismissReports,
    findTarget,
    ModerationError,
    profileSnapshot,
    setRole,
    unbanUser,
} from "../services/moderation.js";
import { closeReports, REPORT_REASONS, REPORT_TARGETS } from "../services/reports.js";
import { findAccount, findAccounts, PERMANENT_BAN, roleName, roleValue, ROLES } from "../services/staff.js";
import { parseObjectId } from "../utils/object-id.js";
import { literalRegex } from "../utils/regex.js";

// Pannello di moderazione: segnalazioni, utenti, eliminazioni, blocchi, ruoli e registro.
// Tutto richiede almeno il ruolo di moderatore; ruoli, eliminazione degli account e
// registro solo l'amministratore.
const router = Router();
router.use("/api/admin", authenticateToken, requireRole(ROLES.MODERATOR));
const adminOnly = requireRole(ROLES.ADMIN);

const PAGE_SIZE = 20;
const MAX_BAN_DAYS = 3650;
const DAY_MS = 24 * 60 * 60 * 1000;

const fail = (status, error) => { throw new ModerationError(status, error); };

/** Gestore che trasforma ModerationError in { status, error } e ogni altro errore in un 500 */
const adminRequest = (handler) => async (request, response) => {
    try {
        await handler(request, response);
    } catch (err) {
        if (err instanceof ModerationError) {
            response.status(err.status).send({ status: err.status, error: err.message });
        } else {
            console.error(`${request.method} ${request.path}:`, err);
            response.status(500).send({ status: 500, error: "Unable to complete the request." });
        }
    }
};

/** Pagina richiesta (da 1) e quanti elementi saltare */
function readPage(query) {
    const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
    return { page, skip: (page - 1) * PAGE_SIZE };
}

/** Motivo di un'azione, max 500 caratteri: 400 se è obbligatorio e manca */
function readReason(body, required) {
    const reason = typeof body.reason === "string" ? body.reason.trim().substring(0, 500) : "";
    if (required && !reason) fail(400, "A reason is required for this action.");
    return reason;
}

function readId(value, error) {
    return parseObjectId(value) ?? fail(400, error);
}

function readTargetType(value) {
    if (!REPORT_TARGETS.includes(value)) fail(400, "Invalid target type: use note, comment or user.");
    return value;
}

/** Username dei profili indicati: Map id → username */
async function usernames(ids) {
    if (ids.length === 0) return new Map();
    const users = await usersCollection
        .find({ _id: { $in: ids } }, { projection: { username: 1 } })
        .toArray();
    return new Map(users.map((u) => [u._id.toString(), u.username]));
}

/** Conteggi per utente (Map id → n) di una collezione, raggruppando per field */
async function countBy(collection, field, ids, extraMatch = {}) {
    const rows = await collection.aggregate([
        { $match: { ...extraMatch, [field]: { $in: ids } } },
        { $group: { _id: `$${field}`, n: { $sum: 1 } } }
    ]).toArray();
    return new Map(rows.map((r) => [r._id.toString(), r.n]));
}

/** Il moderatore può agire su questo autore? (stesse regole di checkCanModerate) */
function canModerate(actor, authorId, account) {
    return String(authorId) !== actor.id && (account?.role ?? ROLES.USER) < actor.role;
}

/**
 * Può ignorare le segnalazioni su questo contenuto? L'amministratore sempre, anche sui
 * propri contenuti o su quelli di un altro amministratore: sopra di lui non c'è nessuno
 * e quelle segnalazioni resterebbero in coda per sempre. Il moderatore con le regole di
 * gerarchia, così non archivia le segnalazioni su di sé o su un altro moderatore.
 */
function canDismiss(actor, authorId, account) {
    return actor.role >= ROLES.ADMIN || canModerate(actor, authorId, account);
}

/** Può eliminare il contenuto? Gerarchia, e per un account serve l'amministratore */
function canDelete(actor, type, authorId, account) {
    return canModerate(actor, authorId, account) && (type !== "user" || actor.role >= ROLES.ADMIN);
}

/**
 * Contenuto su cui agire. Se non esiste più, le sue segnalazioni ancora aperte si
 * chiudono (l'autore l'ha eliminato) e la risposta è 404.
 */
async function loadTarget(type, id) {
    const target = await findTarget(type, id);
    if (!target) {
        await closeReports(type, [id]);
        fail(404, "The content no longer exists: its open reports have been closed.");
    }
    return target;
}

/**
 * Eliminazione da moderatore, comune a segnalazioni ed endpoint diretti: regole di
 * gerarchia, motivo obbligatorio e, per un account, ruolo di amministratore e password.
 */
async function moderateDelete(actor, type, id, body) {
    const reason = readReason(body, true);
    if (type === "user" && actor.role < ROLES.ADMIN) fail(403, "Only an administrator can delete an account.");
    const target = await loadTarget(type, id);
    await checkCanModerate(actor, target.authorId);
    if (type === "user") await confirmPassword(actor, body.password);
    return deleteTarget(actor, target, reason);
}

// Numeri per la pagina iniziale del pannello
router.get("/api/admin/stats", adminRequest(async (request, response) => {
    const [users, notes, comments, openReports, openTargets, staff] = await Promise.all([
        usersCollection.estimatedDocumentCount(),
        notesCollection.estimatedDocumentCount(),
        commentsCollection.estimatedDocumentCount(),
        reportsCollection.countDocuments({ status: "open" }),
        reportsCollection.aggregate([
            { $match: { status: "open" } },
            { $group: { _id: { type: "$target_type", id: "$target_id" } } },
            { $count: "n" }
        ]).toArray(),
        new sql.Request().query(`SELECT
                SUM(CASE WHEN staff_role = 1 THEN 1 ELSE 0 END) AS moderators,
                SUM(CASE WHEN staff_role = 2 THEN 1 ELSE 0 END) AS admins,
                SUM(CASE WHEN banned_until > SYSUTCDATETIME() THEN 1 ELSE 0 END) AS banned
            FROM users`)
    ]);
    const counts = staff.recordset[0];
    response.send({
        status: 200,
        users, notes, comments,
        open_reports: openReports,
        reported_contents: openTargets[0]?.n ?? 0,
        moderators: counts.moderators ?? 0,
        admins: counts.admins ?? 0,
        banned: counts.banned ?? 0
    });
}));

// Coda delle segnalazioni aperte, raggruppate per contenuto: prima i contenuti con più
// segnalazioni, a parità i più vecchi. Query: target_type (facoltativo), page.
router.get("/api/admin/reports", adminRequest(async (request, response) => {
    const { page, skip } = readPage(request.query);
    const match = { status: "open" };
    if (request.query.target_type) match.target_type = readTargetType(request.query.target_type);

    const [result] = await reportsCollection.aggregate([
        { $match: match },
        { $sort: { created_at: -1 } },
        {
            $group: {
                _id: { type: "$target_type", id: "$target_id" },
                target_author_id: { $first: "$target_author_id" },
                snapshot: { $first: "$snapshot" },
                count: { $sum: 1 },
                first_reported_at: { $min: "$created_at" },
                last_reported_at: { $max: "$created_at" },
                reasons: { $push: "$reason" },
                reports: { $push: { reason: "$reason", details: "$details", created_at: "$created_at" } }
            }
        },
        { $sort: { count: -1, first_reported_at: 1 } },
        {
            $facet: {
                items: [
                    { $skip: skip },
                    { $limit: PAGE_SIZE },
                    // Le 20 segnalazioni più recenti bastano per capire il caso
                    { $set: { reports: { $slice: ["$reports", 20] } } }
                ],
                total: [{ $count: "n" }]
            }
        }
    ]).toArray();

    const authorIds = result.items.map((item) => item.target_author_id);
    const [accounts, names] = await Promise.all([findAccounts(authorIds), usernames(authorIds)]);
    const items = result.items.map((item) => {
        const authorId = item.target_author_id.toString();
        const account = accounts.get(authorId) ?? null;
        const reasons = Object.fromEntries(REPORT_REASONS.map((r) => [r, 0]));
        for (const reason of item.reasons) reasons[reason] = (reasons[reason] ?? 0) + 1;
        return {
            target_type: item._id.type,
            target_id: item._id.id,
            target_author_id: item.target_author_id,
            target_author_username: names.get(authorId) ?? null,
            target_author_role: roleName(account?.role),
            target_author_ban: account?.ban ?? null,
            can_dismiss: canDismiss(request.user, authorId, account),
            can_delete: canDelete(request.user, item._id.type, authorId, account),
            snapshot: item.snapshot,
            count: item.count,
            reasons,
            first_reported_at: item.first_reported_at,
            last_reported_at: item.last_reported_at,
            reports: item.reports
        };
    });
    response.send({ status: 200, items, total: result.total[0]?.n ?? 0, page, page_size: PAGE_SIZE });
}));

// Chiude tutte le segnalazioni aperte su un contenuto.
// Body: { target_type, target_id, action: "dismiss" | "delete", reason, password }.
// "dismiss" le ignora (motivo facoltativo): il moderatore solo su contenuti di utenti con
// un ruolo più basso, l'amministratore su tutti, anche i propri. "delete" elimina il
// contenuto (motivo obbligatorio, regole di gerarchia anche per l'amministratore; per un
// account servono amministratore e password).
router.put("/api/admin/reports", adminRequest(async (request, response) => {
    const body = request.body ?? {};
    const type = readTargetType(body.target_type);
    const id = readId(body.target_id, "Invalid target id.");

    let closed;
    if (body.action === "dismiss") {
        const target = await loadTarget(type, id);
        // Stessa regola di canDismiss: l'amministratore può ignorare qualsiasi segnalazione
        if (request.user.role < ROLES.ADMIN) await checkCanModerate(request.user, target.authorId);
        closed = await dismissReports(request.user, target, readReason(body, false));
    } else if (body.action === "delete") {
        closed = await moderateDelete(request.user, type, id, body);
    } else {
        fail(400, "Invalid action: use dismiss or delete.");
    }
    response.send({ status: 200, reports_closed: closed });
}));

// Elimina una nota (con valutazioni, commenti e allegati). Body: { note_id, reason }
router.delete("/api/admin/notes", adminRequest(async (request, response) => {
    const body = request.body ?? {};
    const closed = await moderateDelete(request.user, "note", readId(body.note_id, "Invalid note id."), body);
    response.send({ status: 200, reports_closed: closed });
}));

// Elimina un commento (un commento principale con le sue risposte). Body: { comment_id, reason }
router.delete("/api/admin/comments", adminRequest(async (request, response) => {
    const body = request.body ?? {};
    const closed = await moderateDelete(request.user, "comment", readId(body.comment_id, "Invalid comment id."), body);
    response.send({ status: 200, reports_closed: closed });
}));

// Elimina un account con tutti i suoi dati (solo amministratore). Body: { user_id, reason, password }
router.delete("/api/admin/users", adminOnly, adminRequest(async (request, response) => {
    const body = request.body ?? {};
    const closed = await moderateDelete(request.user, "user", readId(body.user_id, "Invalid user id."), body);
    response.send({ status: 200, reports_closed: closed });
}));

// Ricerca degli utenti. Query: q (parte dello username, o un id), filter ("staff" o
// "banned", facoltativo), page. Niente email: al pannello non servono.
router.get("/api/admin/users", adminRequest(async (request, response) => {
    const { page, skip } = readPage(request.query);
    const filter = {};

    const q = typeof request.query.q === "string" ? request.query.q.trim().substring(0, 50) : "";
    if (q) {
        const id = parseObjectId(q);
        filter.$or = [{ username: literalRegex(q) }];
        if (id) filter.$or.push({ _id: id });
    }
    if (request.query.filter === "staff" || request.query.filter === "banned") {
        const condition = request.query.filter === "staff" ? "staff_role > 0" : "banned_until > SYSUTCDATETIME()";
        const result = await new sql.Request().query(`SELECT _id FROM users WHERE ${condition}`);
        filter._id = { $in: result.recordset.map((row) => parseObjectId(row._id)).filter(Boolean) };
    } else if (request.query.filter) {
        fail(400, "Invalid filter: use staff or banned.");
    }

    const [users, total] = await Promise.all([
        usersCollection.find(filter, { projection: { username: 1, profile_pic_url: 1, school: 1, subject: 1 } })
            .sort({ username: 1 }).skip(skip).limit(PAGE_SIZE).toArray(),
        usersCollection.countDocuments(filter)
    ]);
    const ids = users.map((u) => u._id);
    const [accounts, notes, comments, reports] = await Promise.all([
        findAccounts(ids),
        countBy(notesCollection, "author_id", ids),
        countBy(commentsCollection, "user_id", ids),
        countBy(reportsCollection, "target_author_id", ids, { status: "open" })
    ]);

    const items = users.map((user) => {
        const id = user._id.toString();
        const account = accounts.get(id) ?? null;
        return {
            id,
            username: user.username ?? "",
            profile_pic_url: user.profile_pic_url ?? "",
            school: user.school ?? "",
            subject: user.subject ?? "",
            staff_role: roleName(account?.role),
            ban: account?.ban ?? null,
            notes: notes.get(id) ?? 0,
            comments: comments.get(id) ?? 0,
            open_reports: reports.get(id) ?? 0,
            can_moderate: canModerate(request.user, id, account)
        };
    });
    response.send({ status: 200, items, total, page, page_size: PAGE_SIZE });
}));

// Scheda di un utente: profilo, ruolo, blocco, ultime note e commenti, segnalazioni
// aperte sui suoi contenuti e azioni del registro che lo riguardano. Query: id
router.get("/api/admin/user", adminRequest(async (request, response) => {
    const userId = readId(request.query.id, "Invalid user id.");
    const user = await usersCollection.findOne({ _id: userId });
    if (!user) fail(404, "User not found.");
    const account = await findAccount(userId);

    const [notes, comments, openReports, history] = await Promise.all([
        notesCollection.find({ author_id: userId }, {
            projection: { title: 1, data_upload: 1, data_last_modified: 1, avg_rating: 1, no_of_ratings: 1 }
        }).sort({ data_last_modified: -1 }).limit(50).toArray(),
        commentsCollection.find({ user_id: userId }).sort({ date: -1 }).limit(50).toArray(),
        reportsCollection.aggregate([
            { $match: { status: "open", target_author_id: userId } },
            { $group: { _id: "$target_type", n: { $sum: 1 } } }
        ]).toArray(),
        moderationLogCollection.find({ $or: [{ target_id: userId }, { target_author_id: userId }] })
            .sort({ created_at: -1 }).limit(20).toArray()
    ]);

    // Le risposte non hanno post_id: la nota è quella del commento principale
    const parentIds = comments.filter((c) => !c.post_id && c.parent_id).map((c) => c.parent_id);
    const parents = parentIds.length === 0 ? [] : await commentsCollection
        .find({ _id: { $in: parentIds } }, { projection: { post_id: 1 } }).toArray();
    const noteOfParent = new Map(parents.map((p) => [p._id.toString(), p.post_id]));
    const actorNames = await usernames([...new Set(history.map((h) => h.actor_id.toString()))].map(parseObjectId));

    response.send({
        status: 200,
        user: {
            id: userId,
            ...profileSnapshot(user),
            role: user.role ?? "",
            staff_role: roleName(account?.role),
            ban: account?.ban ?? null,
            account_exists: !!account,
            can_moderate: canModerate(request.user, userId, account)
        },
        notes: notes.map((n) => ({
            id: n._id, title: n.title, data_upload: n.data_upload, data_last_modified: n.data_last_modified,
            avg_rating: n.avg_rating, no_of_ratings: n.no_of_ratings
        })),
        comments: comments.map((c) => ({
            id: c._id, text: c.text, date: c.date, likes: c.likes, parent_id: c.parent_id ?? null,
            note_id: c.post_id ?? noteOfParent.get(c.parent_id?.toString()) ?? null
        })),
        open_reports: Object.fromEntries(openReports.map((r) => [r._id, r.n])),
        history: history.map((h) => ({ ...h, actor_username: actorNames.get(h.actor_id.toString()) ?? null }))
    });
}));

// Blocca un utente. Body: { user_id, days (1-3650) | permanent: true, reason, password }.
// Il blocco definitivo richiede la password. Chiude tutte le sue sessioni e, se era un
// moderatore (solo un amministratore può bloccarlo), gli toglie il ruolo.
router.put("/api/admin/users/ban", adminRequest(async (request, response) => {
    const body = request.body ?? {};
    const userId = readId(body.user_id, "Invalid user id.");
    const reason = readReason(body, true);
    const permanent = body.permanent === true;
    const days = Number(body.days);
    if (!permanent && !(Number.isInteger(days) && days >= 1 && days <= MAX_BAN_DAYS)) {
        fail(400, `Choose a ban length between 1 and ${MAX_BAN_DAYS} days, or a permanent ban.`);
    }

    const target = await findTarget("user", userId);
    if (!target) fail(404, "User not found.");
    await checkCanModerate(request.user, userId);
    if (permanent) await confirmPassword(request.user, body.password);

    const until = permanent ? PERMANENT_BAN : new Date(Date.now() + days * DAY_MS);
    const ban = await banUser(request.user, target, until, reason);
    response.send({ status: 200, ban });
}));

// Sblocca un utente. Body: { user_id, reason (facoltativo) }
router.put("/api/admin/users/unban", adminRequest(async (request, response) => {
    const body = request.body ?? {};
    const userId = readId(body.user_id, "Invalid user id.");
    const target = await findTarget("user", userId);
    if (!target) fail(404, "User not found.");
    await checkCanModerate(request.user, userId);
    await unbanUser(request.user, target, readReason(body, false));
    response.send({ status: 200 });
}));

// Nomina o revoca un moderatore (solo amministratore). Body: { user_id, role: "user" |
// "moderator", reason, password }. Il ruolo di amministratore si assegna solo con
// scripts/set-role.js, dal server.
router.put("/api/admin/users/role", adminOnly, adminRequest(async (request, response) => {
    const body = request.body ?? {};
    const userId = readId(body.user_id, "Invalid user id.");
    const role = roleValue(body.role);
    if (role !== ROLES.USER && role !== ROLES.MODERATOR) {
        fail(400, "The role can only be user or moderator.");
    }
    const reason = readReason(body, false);

    const target = await findTarget("user", userId);
    if (!target) fail(404, "User not found.");
    const account = await checkCanModerate(request.user, userId);
    if (!account) fail(404, "User not found.");
    if (role === ROLES.MODERATOR && account.ban) fail(409, "Lift the ban before making this user a moderator.");
    await confirmPassword(request.user, body.password);

    if (account.role !== role) await setRole(request.user, target, role, account.role, reason);
    response.send({ status: 200, staff_role: roleName(role) });
}));

// Registro delle azioni di moderazione (solo amministratore), dal più recente.
// Query: target_id, actor_id (facoltativi), page.
router.get("/api/admin/log", adminOnly, adminRequest(async (request, response) => {
    const { page, skip } = readPage(request.query);
    const filter = {};
    if (request.query.target_id) {
        const id = readId(request.query.target_id, "Invalid target id.");
        filter.$or = [{ target_id: id }, { target_author_id: id }];
    }
    if (request.query.actor_id) filter.actor_id = readId(request.query.actor_id, "Invalid actor id.");

    const [entries, total] = await Promise.all([
        moderationLogCollection.find(filter).sort({ created_at: -1 }).skip(skip).limit(PAGE_SIZE).toArray(),
        moderationLogCollection.countDocuments(filter)
    ]);
    const ids = [...new Set(entries.flatMap((e) => [e.actor_id, e.target_author_id]).filter(Boolean).map(String))];
    const names = await usernames(ids.map(parseObjectId));
    const items = entries.map((e) => ({
        ...e,
        actor_username: names.get(e.actor_id.toString()) ?? null,
        target_author_username: e.target_author_id ? names.get(e.target_author_id.toString()) ?? null : null
    }));
    response.send({ status: 200, items, total, page, page_size: PAGE_SIZE });
}));

export default router;
