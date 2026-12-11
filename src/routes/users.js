import { Router } from "express";
import fs from "node:fs";
import path from "node:path";
import { ObjectId } from "mongodb";
import sql from "mssql";
import { PROFILE_PICS_DIR } from "../config.js";
import { usersCollection } from "../db/mongo.js";
import { authenticateToken } from "../middleware/auth.js";
import { uploadAvatarImage } from "../middleware/uploads.js";
import { deleteUserData } from "../services/accounts.js";
import { findAccounts, roleName } from "../services/staff.js";
import { parseBirthdate } from "../utils/birthdate.js";
import { parseObjectId } from "../utils/object-id.js";

// Profili utente: elenco pubblico, modifica ed eliminazione del proprio profilo
const router = Router();

/**
 * Aggiunge a ogni profilo staff_role ("user" | "moderator" | "admin"), letto dagli
 * account in MSSQL: "user" anche se l'account non esiste più e resta solo il profilo.
 */
async function withStaffRole(users) {
    const accounts = await findAccounts(users.map((u) => u._id));
    return users.map((u) => ({
        ...u,
        staff_role: roleName(accounts.get(String(u._id))?.role),
    }));
}

router.get("/api/users/", async (request, response) => {
    try {
        const raw = request.query.include_id;
        if (raw) {
            // accetta array, oggetto (qs lo crea oltre 20 elementi) o stringa singola
            const ids = Array.isArray(raw) ? raw
                : typeof raw === "object" ? Object.values(raw)
                : [raw];
            const validIds = ids
                .filter(id => typeof id === "string" && /^[0-9a-f]{24}$/i.test(id))
                .map(id => ObjectId.createFromHexString(id));
            const users = await usersCollection.find({ _id: { $in: validIds } }).toArray();
            response.send({ users: await withStaffRole(users) });
        } else {
            response.send({ users: await withStaffRole(await usersCollection.find({}).toArray()) });
        }
    } catch (err) {
        console.error(err);
        response.status(500).send({ error: "Errore interno" });
    }
});

router.put("/api/user", authenticateToken, uploadAvatarImage, async (request, response) => {
    const body = request.body;
    if (!body.username || !body.birthdate) {
        return response.status(400).send({ status: 400, error: "username and birthdate are required." });
    }
    const birthdate = parseBirthdate(body.birthdate);
    if (birthdate.error) return response.status(400).send({ status: 400, error: birthdate.error });
    const update = {
        role: body.role,
        school: body.school ? body.school.trim().substring(0, 40) : "",
        bio: body.bio ? body.bio.trim().substring(0, 500) : "",
        subject: body.subject ? body.subject.trim().substring(0, 40) : "",
        birthdate: birthdate.value,
        username: body.username.trim().substring(0, 30)
    };
    // Il genere cambia solo se è uno dei valori previsti: senza, resta quello salvato
    if (["male", "female", "other"].includes(body.gender)) update.gender = body.gender;
    // L'immagine cambia solo se viene rimossa o caricata: senza avatar resta com'era
    const avatarFile = request.user.id + '.jpeg';
    if (body.pic_deleted) update.profile_pic_url = "";
    else if (request.avatarJpeg) update.profile_pic_url = avatarFile;

    try {
        // Prima il file, poi il database: profile_pic_url non punta mai a un file mancante
        if (!body.pic_deleted && request.avatarJpeg) {
            await fs.promises.writeFile(path.join(PROFILE_PICS_DIR, avatarFile), request.avatarJpeg);
        }
        await usersCollection.updateOne({ _id: ObjectId.createFromHexString(request.user.id) }, {
            $set: update
        });
    } catch (err) {
        console.error("Aggiornamento del profilo non riuscito:", err);
        return response.status(500).send({ status: 500, error: "Unable to update the profile." });
    }

    if (body.pic_deleted) {
        fs.unlink(path.join(PROFILE_PICS_DIR, avatarFile), () => { });
    }
    response.send({ status: 200 });
});

// Elimina il proprio account: note (con valutazioni, commenti e allegati), commenti,
// like e valutazioni date, immagine e profilo in MongoDB, poi le credenziali in MSSQL.
// Basta la sessione: authenticateToken controlla già che l'account esista ancora.
// MongoDB e MSSQL non hanno una transazione comune: le credenziali si cancellano per
// ultime, così se qualcosa fallisce l'utente può ancora autenticarsi e riprovare
// (ogni passaggio si può ripetere).
router.delete("/api/user", authenticateToken, async (request, response) => {
    const userId = parseObjectId(request.user.id);
    if (!userId) {
        return response.status(400).send({ status: 400, error: "Invalid user id." });
    }

    try {
        const deleted = await deleteUserData(userId);
        await new sql.Request()
            .input("id", sql.VarChar(50), request.user.id)
            .query("DELETE FROM users WHERE _id = @id");
        response.send({ status: 200, deleted });
    } catch (err) {
        console.error("Eliminazione dell'account non riuscita:", err);
        response.status(500).send({ status: 500, error: "Unable to delete the account." });
    }
});

export default router;
