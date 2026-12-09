// Ruoli dello staff e blocchi degli account: colonne staff_role, banned_until e
// ban_reason della tabella users in MSSQL (vedi init.sql)
import sql from "mssql";

export const ROLES = Object.freeze({ USER: 0, MODERATOR: 1, ADMIN: 2 });
const ROLE_NAMES = ["user", "moderator", "admin"];

/** Nome del ruolo per il client: "user", "moderator" o "admin" */
export const roleName = (role) => ROLE_NAMES[role] ?? "user";

/** Valore numerico di un nome di ruolo; undefined se il nome non esiste */
export const roleValue = (name) => {
    const index = ROLE_NAMES.indexOf(name);
    return index >= 0 ? index : undefined;
};

// Un blocco definitivo dura fino alla data più lontana che la colonna accetta
export const PERMANENT_BAN = new Date("9999-12-31T00:00:00Z");

/**
 * Blocco in corso, nel formato delle risposte: { until, permanent, reason }, con until
 * null se il blocco è definitivo. null se l'account non è bloccato o il blocco è scaduto.
 */
export function activeBan(bannedUntil, reason) {
    if (!bannedUntil || bannedUntil <= new Date()) return null;
    const permanent = bannedUntil.getUTCFullYear() === 9999;
    return { until: permanent ? null : bannedUntil.toISOString(), permanent, reason: reason ?? "" };
}

/**
 * Ruolo e blocco degli account indicati (id come stringhe o ObjectId):
 * Map id → { role, ban }. Gli account che non esistono più non compaiono.
 */
export async function findAccounts(ids) {
    const unique = [...new Set(ids.map(String))];
    const accounts = new Map();
    // MSSQL accetta al massimo 2100 parametri per richiesta
    for (let start = 0; start < unique.length; start += 1000) {
        const request = new sql.Request();
        const names = unique.slice(start, start + 1000).map((id, i) => {
            request.input(`id${i}`, sql.VarChar(50), id);
            return `@id${i}`;
        });
        const result = await request.query(
            `SELECT _id, staff_role, banned_until, ban_reason FROM users WHERE _id IN (${names.join(", ")})`
        );
        for (const row of result.recordset) {
            accounts.set(row._id, { role: row.staff_role, ban: activeBan(row.banned_until, row.ban_reason) });
        }
    }
    return accounts;
}

/** Ruolo e blocco di un account; null se non esiste */
export async function findAccount(id) {
    return (await findAccounts([id])).get(String(id)) ?? null;
}
