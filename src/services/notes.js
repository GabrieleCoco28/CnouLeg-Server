// Eliminazione delle note (usata da DELETE /api/notes e dall'eliminazione dell'account)
import fs from "node:fs";
import path from "node:path";
import { CONTENT_DIR } from "../config.js";
import { notesCollection, ratingsCollection } from "../db/mongo.js";
import { deleteNoteComments } from "./comments.js";
import { closeReports } from "./reports.js";

/**
 * Elimina una nota con le sue valutazioni, i commenti (e i loro like) e gli allegati,
 * e chiude le segnalazioni aperte sulla nota e sui suoi commenti.
 * Ogni passaggio si può ripetere: se si interrompe a metà, basta richiamarla.
 */
export async function deleteNote(noteId) {
    await notesCollection.deleteOne({ _id: noteId });
    await ratingsCollection.deleteMany({ note_id: noteId });
    await deleteNoteComments(noteId);
    await fs.promises.rm(path.join(CONTENT_DIR, noteId.toHexString()), { recursive: true, force: true });
    await closeReports("note", [noteId]);
}

// Data nel formato delle note: "2026-12-08 10:15:00"
export function currentTimestamp() {
    const dateIso = new Date().toISOString().replace('T', ' ');
    return dateIso.substring(0, dateIso.lastIndexOf('.'));
}
