import { Router } from "express";
import { ObjectId } from "mongodb";
import sql from "mssql";
import { SCHOOL_MAX_LENGTH, SUBJECT_MAX_LENGTH } from "../config.js";
import { usersCollection } from "../db/mongo.js";
import { authenticateToken } from "../middleware/auth.js";
import { uploadAvatarImage } from "../middleware/uploads.js";
import { deleteUserData } from "../services/accounts.js";
import { newAvatarName, removeAvatar, removeStaleAvatars, writeAvatar } from "../services/avatars.js";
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

// Profili degli utenti indicati con include_id (ripetuto). Senza id la lista è vuota: non
// esiste un elenco di tutti gli utenti (il pannello admin ha GET /api/admin/users)
router.get("/api/users/", async (request, response) => {
    try {
        const raw = request.query.include_id ?? [];
        // accetta array, oggetto (qs lo crea oltre 20 elementi) o stringa singola
        const ids = Array.isArray(raw) ? raw : typeof raw === "object" ? Object.values(raw) : [raw];
        const validIds = ids.map(parseObjectId).filter(Boolean);
        if (validIds.length === 0) return response.send({ users: [] });
        const users = await usersCollection.find({ _id: { $in: validIds } }).toArray();
        response.send({ users: await withStaffRole(users) });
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
        school: body.school ? body.school.trim().substring(0, SCHOOL_MAX_LENGTH) : "",
        bio: body.bio ? body.bio.trim().substring(0, 500) : "",
        subject: body.subject ? body.subject.trim().substring(0, SUBJECT_MAX_LENGTH) : "",
        birthdate: birthdate.value,
        username: body.username.trim().substring(0, 30)
    };
    // Il genere cambia solo se è uno dei valori previsti: senza, resta quello salvato
    if (["male", "female", "other"].includes(body.gender)) update.gender = body.gender;
    // L'immagine cambia solo se viene rimossa o caricata: senza avatar resta com'era.
    // Ogni upload ha un nome nuovo (vedi services/avatars.js)
    const newAvatar = !body.pic_deleted && request.avatarJpeg ? newAvatarName(request.user.id) : null;
    if (body.pic_deleted) update.profile_pic_url = "";
    else if (newAvatar) update.profile_pic_url = newAvatar;

    // Prima il file nuovo, poi il database, infine il file precedente: profile_pic_url non
    // punta mai a un file mancante. findOneAndUpdate restituisce il profilo com'era, quindi
    // il nome del file sostituito da questa richiesta
    let previous;
    try {
        if (newAvatar) await writeAvatar(newAvatar, request.avatarJpeg);
        previous = await usersCollection.findOneAndUpdate(
            { _id: ObjectId.createFromHexString(request.user.id) },
            { $set: update },
            { returnDocument: "before", projection: { profile_pic_url: 1 } }
        );
    } catch (err) {
        console.error("Aggiornamento del profilo non riuscito:", err);
        if (newAvatar) await removeAvatar(newAvatar).catch(() => { });
        return response.status(500).send({ status: 500, error: "Unable to update the profile." });
    }
    if (!previous) {
        if (newAvatar) await removeAvatar(newAvatar).catch(() => { });
        return response.status(404).send({ status: 404, error: "Profile not found." });
    }

    const picture = update.profile_pic_url ?? previous.profile_pic_url ?? "";
    if ("profile_pic_url" in update) {
        // Un errore qui lascia al massimo un file orfano, eliminato a un prossimo cambio di foto
        try {
            if (previous.profile_pic_url && previous.profile_pic_url !== picture) {
                await removeAvatar(previous.profile_pic_url);
            }
            await removeStaleAvatars(request.user.id, picture);
        } catch (err) {
            console.error("Immagine di profilo precedente non eliminata:", err);
        }
    }
    response.send({ status: 200, profile_pic_url: picture });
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
