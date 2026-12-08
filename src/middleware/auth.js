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

// Il token vale ancora? L'account deve esistere (le credenziali in MSSQL sono l'ultima
// cosa cancellata da DELETE /api/user) e la versione del token deve essere quella
// attuale. I token emessi prima di token_version non hanno "ver": valgono come versione 0.
async function isSessionValid(user) {
    if (typeof user.id !== "string") return false;
    const result = await new sql.Request()
        .input("id", sql.VarChar(50), user.id)
        .query("SELECT token_version FROM users WHERE _id = @id");
    const account = result.recordset[0];
    return !!account && (user.ver ?? 0) === account.token_version;
}

/**
 * Richiede un token valido di un account che esiste ancora, con la versione attuale:
 * i token non scadono, quindi senza il controllo quello di un account eliminato, o
 * emesso prima di un cambio password, resterebbe utilizzabile.
 * 401 senza token, con l'account eliminato o con un token superato; 403 con un token non valido.
 */
export async function authenticateToken(req, res, next) {
    const token = readBearerToken(req);
    if (token == null) return res.sendStatus(401);

    const user = verifyToken(token);
    if (!user) return res.sendStatus(403);

    try {
        if (!(await isSessionValid(user))) return res.sendStatus(401);
    } catch (err) {
        console.error("Verifica dell'account non riuscita:", err);
        return res.status(500).send({ status: 500, error: "Unable to verify the session." });
    }
    req.user = user;
    next();
}

/**
 * Come authenticateToken, ma la richiesta prosegue comunque: req.user c'è solo
 * con un token valido, di un account che esiste ancora e con la versione attuale.
 */
export async function authenticateTokenOptional(req, res, next) {
    const token = readBearerToken(req);
    const user = token == null ? null : verifyToken(token);

    if (user) {
        try {
            if (await isSessionValid(user)) req.user = user;
        } catch (err) {
            console.error("Verifica dell'account non riuscita:", err);
        }
    }
    next();
}
