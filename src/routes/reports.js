import { Router } from "express";
import { ObjectId } from "mongodb";
import { reportsCollection } from "../db/mongo.js";
import { authenticateToken } from "../middleware/auth.js";
import { findTarget } from "../services/moderation.js";
import { REPORT_REASONS, REPORT_TARGETS } from "../services/reports.js";
import { parseObjectId } from "../utils/object-id.js";

// Segnalazioni degli utenti su note, commenti e profili (le gestiscono i moderatori in /api/admin)
const router = Router();

const DAILY_REPORT_LIMIT = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

const badRequest = (response, error) => response.status(400).send({ status: 400, error });

// Segnala un contenuto. Body: { target_type, target_id, reason, details }.
// Una segnalazione già aperta sullo stesso contenuto risponde come una nuova, senza
// crearne un'altra: chi la ripete non scopre nulla e il moderatore la conta una volta.
router.post("/api/reports", authenticateToken, async (request, response) => {
    const body = request.body ?? {};
    const targetType = body.target_type;
    if (!REPORT_TARGETS.includes(targetType)) {
        return badRequest(response, "Invalid target type: use note, comment or user.");
    }
    const targetId = parseObjectId(body.target_id);
    if (!targetId) return badRequest(response, "Invalid target id.");
    if (!REPORT_REASONS.includes(body.reason)) {
        return badRequest(response, `Invalid reason: use ${REPORT_REASONS.join(", ")}.`);
    }
    const details = typeof body.details === "string" ? body.details.trim().substring(0, 500) : "";
    if (body.reason === "other" && !details) {
        return badRequest(response, "Describe the problem when the reason is \"other\".");
    }

    try {
        const target = await findTarget(targetType, targetId);
        if (!target) {
            return response.status(404).send({ status: 404, error: "Content not found." });
        }
        if (target.authorId.toString() === request.user.id) {
            return badRequest(response, targetType === "user"
                ? "You cannot report yourself."
                : "You cannot report your own content.");
        }

        const reporterId = ObjectId.createFromHexString(request.user.id);
        const recent = await reportsCollection.countDocuments(
            { reporter_id: reporterId, created_at: { $gte: new Date(Date.now() - DAY_MS) } },
            { limit: DAILY_REPORT_LIMIT }
        );
        if (recent >= DAILY_REPORT_LIMIT) {
            return response.status(429).send({ status: 429, error: "Too many reports in the last 24 hours: try again later." });
        }

        try {
            await reportsCollection.insertOne({
                target_type: targetType,
                target_id: targetId,
                target_author_id: target.authorId,
                reporter_id: reporterId,
                reason: body.reason,
                details,
                snapshot: target.snapshot,
                status: "open",
                created_at: new Date(),
                resolved_at: null,
                resolved_by: null,
                action: null
            });
        } catch (err) {
            // 11000: c'è già una segnalazione aperta di questo utente su questo contenuto
            if (err.code !== 11000) throw err;
        }
        response.send({ status: 201 });
    } catch (err) {
        console.error("Segnalazione non riuscita:", err);
        response.status(500).send({ status: 500, error: "Unable to send the report." });
    }
});

export default router;
