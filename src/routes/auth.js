import { Router } from "express";
import sql from "mssql";
import { SCHOOL_MAX_LENGTH, SUBJECT_MAX_LENGTH } from "../config.js";
import { usersCollection } from "../db/mongo.js";
import { authenticateToken, generateAccessToken } from "../middleware/auth.js";
import { activeBan, roleName } from "../services/staff.js";
import { parseBirthdate } from "../utils/birthdate.js";
import { hashPassword, verifyPassword } from "../utils/password.js";

// Account: registrazione, login, verifica di token ed email, cambio di password ed email
// (credenziali in MSSQL, profilo in MongoDB)
const router = Router();

// Normalizza l'email ricevuta dal client: stringa, senza spazi, minuscola, max 255 caratteri (come la colonna)
function normalizeEmail(value) {
    if (typeof value !== "string") return null;
    const email = value.trim().toLowerCase();
    return email.length > 0 && email.length <= 255 ? email : null;
}

router.get("/api/validate_email", async (request, response) => {
    const email = normalizeEmail(request.query.email);
    if (!email) return response.status(400).send({ error: "Invalid email." });
    try {
        const result = await new sql.Request()
            .input("email", sql.NVarChar(255), email)
            .query("SELECT _id FROM users WHERE email = @email");
        response.send({ exists: result.recordset.length > 0 });
    } catch (err) {
        console.error("validate_email:", err);
        response.sendStatus(500);
    }
});

// Sessione valida: id dell'utente e ruolo nello staff ("user", "moderator" o "admin")
router.get("/api/auth", authenticateToken, (request, response) => {
    response.send({ id: request.user.id, role: roleName(request.user.role) });
});

router.post("/api/user", async (request, response) => {
    const body = request.body;
    const email = normalizeEmail(body.email);
    if (!email || typeof body.password !== "string" || body.password.length === 0) {
        return response.status(400).send({ error: "Email and password are required." });
    }
    const birthdate = parseBirthdate(body.birthdate);
    if (birthdate.error) return response.status(400).send({ error: birthdate.error });
    let insertedId;
    try {
        // Prima l'hash (bcrypt è lento): se fallisce non resta un profilo senza credenziali
        const passwordHash = await hashPassword(body.password);
        insertedId = (await usersCollection.insertOne({
            username: body.username.trim().substring(0, 30),
            birthdate: birthdate.value,
            gender: body.gender,
            role: body.role ? body.role : "other",
            school: body.school ? body.school.trim().substring(0, SCHOOL_MAX_LENGTH) : "",
            bio: body.bio ? body.bio.trim().substring(0, 500) : "",
            subject: body.subject ? body.subject.trim().substring(0, SUBJECT_MAX_LENGTH) : "",
            profile_pic_url: ""
        })).insertedId;

        const result = await new sql.Request()
            .input("id", sql.VarChar(50), insertedId.toString())
            .input("email", sql.NVarChar(255), email)
            .input("hash", sql.VarChar(60), passwordHash)
            .query("INSERT INTO users (_id, email, hash_password) VALUES (@id, @email, @hash)");
        response.send({ insertedId, result: result.output });
    } catch (err) {
        // Se l'inserimento in SQL fallisce, rimuove il profilo già creato in MongoDB
        if (insertedId) await usersCollection.deleteOne({ _id: insertedId }).catch(() => { });
        // 2627/2601: violazione del vincolo UNIQUE sull'email
        if (err.number === 2627 || err.number === 2601) {
            return response.status(409).send({ error: "Email already registered." });
        }
        console.error("registrazione:", err);
        response.sendStatus(500);
    }
});

router.post("/api/login", async (request, response) => {
    const email = normalizeEmail(request.body.email);
    if (!email || typeof request.body.password !== "string") {
        return response.status(400).send({ error: "Email and password are required." });
    }
    try {
        const result = await new sql.Request()
            .input("email", sql.NVarChar(255), email)
            .query("SELECT _id, hash_password, token_version, banned_until, ban_reason FROM users WHERE email = @email");
        if (result.recordset.length > 0) {
            const account = result.recordset[0];
            if (await verifyPassword(request.body.password, account.hash_password)) {
                // Il blocco si comunica solo dopo la password giusta: chi non la conosce
                // non scopre se l'account è bloccato
                const ban = activeBan(account.banned_until, account.ban_reason);
                if (ban) {
                    return response.status(403).send({ status: 403, error: "This account is suspended.", ...ban });
                }
                const token = generateAccessToken(account._id, account.token_version);
                response.json({ token });
            } else
                response.sendStatus(401);
        } else
            response.sendStatus(404);
    } catch (err) {
        console.error("login:", err);
        response.sendStatus(500);
    }
});

// Password attuale sbagliata: 403 con { error }, mai 401. Il client tratta il 401 come
// sessione scaduta e farebbe uscire l'utente; un 403 con { error } è un permesso negato.
const wrongPassword = (response) =>
    response.status(403).send({ status: 403, error: "Wrong password." });

// Credenziali dell'utente autenticato (authenticateToken ha già verificato che esista)
async function findCredentials(userId) {
    const result = await new sql.Request()
        .input("id", sql.VarChar(50), userId)
        .query("SELECT email, hash_password FROM users WHERE _id = @id");
    return result.recordset[0];
}

// Cambia la password. Body: { current_password, new_password }.
// Incrementa token_version, così tutte le altre sessioni smettono di valere, e
// restituisce un token nuovo per il dispositivo che ha fatto la richiesta.
router.put("/api/user/password", authenticateToken, async (request, response) => {
    const { current_password: currentPassword, new_password: newPassword } = request.body ?? {};
    if (typeof currentPassword !== "string" || typeof newPassword !== "string" || newPassword.length === 0) {
        return response.status(400).send({ status: 400, error: "Current and new password are required." });
    }

    try {
        const account = await findCredentials(request.user.id);
        if (!(await verifyPassword(currentPassword, account.hash_password))) {
            return wrongPassword(response);
        }

        const result = await new sql.Request()
            .input("id", sql.VarChar(50), request.user.id)
            .input("hash", sql.VarChar(60), await hashPassword(newPassword))
            .query(`UPDATE users SET hash_password = @hash, token_version = token_version + 1
                    OUTPUT inserted.token_version WHERE _id = @id`);
        const token = generateAccessToken(request.user.id, result.recordset[0].token_version);
        response.send({ status: 200, token });
    } catch (err) {
        console.error("Cambio password non riuscito:", err);
        response.status(500).send({ status: 500, error: "Unable to change the password." });
    }
});

// Cambia l'email di accesso. Body: { email, password } con la password attuale.
// Le sessioni restano valide: senza la password non si può cambiare l'email.
router.put("/api/user/email", authenticateToken, async (request, response) => {
    const email = normalizeEmail(request.body?.email);
    const password = request.body?.password;
    if (!email || typeof password !== "string") {
        return response.status(400).send({ status: 400, error: "Email and password are required." });
    }

    try {
        const account = await findCredentials(request.user.id);
        if (!(await verifyPassword(password, account.hash_password))) {
            return wrongPassword(response);
        }
        if (account.email === email) {
            return response.send({ status: 200, email });
        }

        await new sql.Request()
            .input("id", sql.VarChar(50), request.user.id)
            .input("email", sql.NVarChar(255), email)
            .query("UPDATE users SET email = @email WHERE _id = @id");
        response.send({ status: 200, email });
    } catch (err) {
        // 2627/2601: violazione del vincolo UNIQUE sull'email
        if (err.number === 2627 || err.number === 2601) {
            return response.status(409).send({ status: 409, error: "Email already registered." });
        }
        console.error("Cambio email non riuscito:", err);
        response.status(500).send({ status: 500, error: "Unable to change the email." });
    }
});

export default router;
