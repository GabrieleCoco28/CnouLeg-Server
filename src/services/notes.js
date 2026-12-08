// Eliminazione delle note, usata da DELETE /api/notes e dall'eliminazione dell'account
import fs from "node:fs";
import path from "node:path";
import { CONTENT_DIR } from "../config.js";
import { notesCollection, ratingsCollection } from "../db/mongo.js";
import { deleteNoteComments } from "./comments.js";

/**
 * Elimina una nota con le sue valutazioni, i commenti (e i loro like) e gli allegati.
 * Ogni passaggio si può ripetere: se si interrompe a metà, basta richiamarla.
 */
export async function deleteNote(noteId) {
    await notesCollection.deleteOne({ _id: noteId });
    await ratingsCollection.deleteMany({ note_id: noteId });
    await deleteNoteComments(noteId);
    await fs.promises.rm(path.join(CONTENT_DIR, noteId.toHexString()), { recursive: true, force: true });
}
