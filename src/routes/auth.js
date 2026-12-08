import { Router } from "express";
import sql from "mssql";
import { usersCollection } from "../db/mongo.js";
import { authenticateToken, generateAccessToken } from "../middleware/auth.js";
import { hashPassword, verifyPassword } from "../utils/password.js";

// Account: registrazione, login e verifica di token ed email (credenziali in MSSQL, profilo in MongoDB)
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

router.get("/api/auth", authenticateToken, (request, response) => {
    response.send({ id: request.user.id });
});

router.post("/api/user", async (request, response) => {
    const body = request.body;
    const email = normalizeEmail(body.email);
    if (!email || typeof body.password !== "string" || body.password.length === 0) {
        return response.status(400).send({ error: "Email and password are required." });
    }
    let insertedId;
    try {
        // Prima l'hash (bcrypt è lento): se fallisce non resta un profilo senza credenziali
        const passwordHash = await hashPassword(body.password);
        insertedId = (await usersCollection.insertOne({
            username: body.username.trim().substring(0, 30),
            birthdate: body.birthdate,
            gender: body.gender,
            role: body.role ? body.role : "other",
            school: body.school ? body.school.trim().substring(0, 40) : "",
            bio: body.bio ? body.bio.trim().substring(0, 500) : "",
            subject: body.subject ? body.subject.trim().substring(0, 40) : "",
            profile_pic_url: ""
        })).insertedId;

        const result = await new sql.Request()
            .input("id", sql.VarChar(50), insertedId.toString())
            .input("email", sql.NVarChar(255), email)
            .input("hash", sql.VarChar(128), passwordHash)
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
            .query("SELECT _id, hash_password FROM users WHERE email = @email");
        if (result.recordset.length > 0) {
            if (await verifyPassword(request.body.password, result.recordset[0].hash_password)) {
                const token = generateAccessToken(result.recordset[0]._id);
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

export default router;
