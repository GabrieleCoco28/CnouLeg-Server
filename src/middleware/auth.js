import jwt from "jsonwebtoken";
import sql from "mssql";

export function generateAccessToken(id) {
    return jwt.sign({ id }, process.env.TOKEN_SECRET, { expiresIn: '39000d' });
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

// L'account esiste ancora? Le credenziali in MSSQL sono l'ultima cosa cancellata
// eliminando un account (DELETE /api/user), quindi fanno da riferimento.
async function accountExists(id) {
    if (typeof id !== "string") return false;
    const result = await new sql.Request()
        .input("id", sql.VarChar(50), id)
        .query("SELECT 1 AS found FROM users WHERE _id = @id");
    return result.recordset.length > 0;
}

/**
 * Richiede un token valido di un account che esiste ancora: i token non scadono,
 * quindi senza il controllo quello di un account eliminato resterebbe utilizzabile.
 * 401 senza token o con l'account eliminato, 403 con un token non valido.
 */
export async function authenticateToken(req, res, next) {
    const token = readBearerToken(req);
    if (token == null) return res.sendStatus(401);

    const user = verifyToken(token);
    if (!user) return res.sendStatus(403);

    try {
        if (!(await accountExists(user.id))) return res.sendStatus(401);
    } catch (err) {
        console.error("Verifica dell'account non riuscita:", err);
        return res.status(500).send({ status: 500, error: "Unable to verify the session." });
    }
    req.user = user;
    next();
}

/**
 * Come authenticateToken, ma la richiesta prosegue comunque: req.user c'è solo
 * con un token valido di un account che esiste ancora.
 */
export async function authenticateTokenOptional(req, res, next) {
    const token = readBearerToken(req);
    const user = token == null ? null : verifyToken(token);

    if (user) {
        try {
            if (await accountExists(user.id)) req.user = user;
        } catch (err) {
            console.error("Verifica dell'account non riuscita:", err);
        }
    }
    next();
}
