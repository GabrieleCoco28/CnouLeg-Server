import jwt from "jsonwebtoken";
import sql from "mssql";

/**
 * Token di sessione: id dell'account e versione dei suoi token (colonna token_version).
 * Cambiando la password la versione aumenta e i token con quella vecchia smettono di valere.
 */
export function generateAccessToken(id, tokenVersion = 0) {
    return jwt.sign({ id, ver: tokenVersion }, process.env.TOKEN_SECRET, { expiresIn: '39000d' });
}

function readBearerToken(req) {
    const authHeader = req.headers['authorization'];
    return authHeader && authHeader.split(' ')[1];
}

// Payload del token se la firma è valida e non è scaduto, altrimenti null
function verifyToken(token) {
    try {
        return jwt.verify(token, process.env.TOKEN_SECRET);
    } catch {
        return null;
    }
}

/**
 * Utente della sessione, con il ruolo nello staff letto dal database, o null se il token
 * non vale più: l'account deve esistere (le credenziali in MSSQL sono l'ultima cosa
 * cancellata da DELETE /api/user), non essere bloccato e la versione del token deve
 * essere quella attuale. I token emessi prima di token_version non hanno "ver": valgono
 * come versione 0. Il ruolo non è nel token, che non scade: così una revoca vale subito.
 */
async function findSessionUser(user) {
    if (typeof user.id !== "string") return null;
    const result = await new sql.Request()
        .input("id", sql.VarChar(50), user.id)
        .query(`SELECT token_version, staff_role,
                       CASE WHEN banned_until > SYSUTCDATETIME() THEN 1 ELSE 0 END AS banned
                FROM users WHERE _id = @id`);
    const account = result.recordset[0];
    if (!account || account.banned || (user.ver ?? 0) !== account.token_version) return null;
    return { ...user, role: account.staff_role };
}

/**
 * Richiede un token valido di un account che esiste ancora, con la versione attuale:
 * i token non scadono, quindi senza il controllo quello di un account eliminato, o
 * emesso prima di un cambio password, resterebbe utilizzabile.
 * 401 senza token, con l'account eliminato o bloccato o con un token superato; 403 con un
 * token non valido. req.user = { id, ver, role }, con role numerico (vedi ROLES).
 */
export async function authenticateToken(req, res, next) {
    const token = readBearerToken(req);
    if (token == null) return res.sendStatus(401);

    const payload = verifyToken(token);
    if (!payload) return res.sendStatus(403);

    let user;
    try {
        user = await findSessionUser(payload);
    } catch (err) {
        console.error("Verifica dell'account non riuscita:", err);
        return res.status(500).send({ status: 500, error: "Unable to verify the session." });
    }
    if (!user) return res.sendStatus(401);
    req.user = user;
    next();
}

/**
 * Dopo authenticateToken: la richiesta prosegue solo se l'utente ha almeno il ruolo
 * minRole. Altrimenti 403 con { error }, che il client tratta come permesso negato
 * (non come sessione scaduta: il moderatore revocato non viene fatto uscire).
 */
export function requireRole(minRole) {
    return (req, res, next) => {
        if (req.user && req.user.role >= minRole) return next();
        res.status(403).send({ status: 403, error: "You do not have permission to do this." });
    };
}

/**
 * Come authenticateToken, ma la richiesta prosegue comunque: req.user c'è solo con un
 * token valido, di un account che esiste ancora, non bloccato e con la versione attuale.
 */
export async function authenticateTokenOptional(req, res, next) {
    const token = readBearerToken(req);
    const payload = token == null ? null : verifyToken(token);

    if (payload) {
        try {
            const user = await findSessionUser(payload);
            if (user) req.user = user;
        } catch (err) {
            console.error("Verifica dell'account non riuscita:", err);
        }
    }
    next();
}
