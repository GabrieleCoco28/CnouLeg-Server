import { setServers } from "node:dns/promises";
import { MongoClient } from "mongodb";

// DNS di Cloudflare per risolvere l'host di MONGO_URI
setServers(['1.1.1.1', '1.0.0.1']);
const uri = process.env.MONGO_URI || `mongodb://mongodb:27017/`;
const dbName = "CnouLeg";

const client = new MongoClient(uri);
const database = client.db(dbName);
export const notesCollection = database.collection("Notes");
export const commentsCollection = database.collection("Comments");
export const usersCollection = database.collection("Users");
export const ratingsCollection = database.collection("Ratings");
export const likesCollection = database.collection("Likes");
export const reportsCollection = database.collection("Reports");
export const moderationLogCollection = database.collection("ModerationLog");

// Giorni dopo la chiusura in cui una segnalazione viene cancellata da MongoDB (indice TTL).
// Per cambiarli su un database esistente non basta modificare il numero: createIndexes
// rifiuta un indice con lo stesso nome e opzioni diverse. Va usato collMod, oppure
// l'indice va eliminato e ricreato al riavvio.
const CLOSED_REPORT_RETENTION_DAYS = 180;

// Indici (createIndexes non fa nulla se esistono già). Senza, ogni ricerca per nota,
// commento o utente leggerebbe l'intera collezione
async function ensureIndexes() {
    await notesCollection.createIndexes([
        // Note di un autore, dalla più recente
        { key: { author_id: 1, data_last_modified: -1 }, name: "author_last_modified" }
    ]);
    await commentsCollection.createIndexes([
        { key: { post_id: 1, date: -1 }, name: "post_date" },
        { key: { parent_id: 1, date: 1 }, name: "parent_date" },
        { key: { user_id: 1 }, name: "user" }
    ]);
    await ratingsCollection.createIndexes([
        // Un solo voto per utente e nota; serve anche per i voti di una nota
        { key: { note_id: 1, user_id: 1 }, name: "one_rating_per_user", unique: true },
        { key: { user_id: 1 }, name: "user" }
    ]);
    await likesCollection.createIndexes([
        // Un solo like per utente e commento; serve anche per i like di un commento
        { key: { comment_id: 1, liker_id: 1 }, name: "one_like_per_user", unique: true },
        { key: { liker_id: 1 }, name: "liker" }
    ]);

    await reportsCollection.createIndexes([
        // Una sola segnalazione aperta per utente e contenuto
        {
            key: { reporter_id: 1, target_type: 1, target_id: 1 },
            name: "one_open_report_per_reporter",
            unique: true,
            partialFilterExpression: { status: "open" }
        },
        // Coda dei moderatori e chiusura delle segnalazioni di un contenuto
        { key: { status: 1, target_type: 1, target_id: 1 }, name: "status_target" },
        // Limite giornaliero di segnalazioni per utente
        { key: { reporter_id: 1, created_at: -1 }, name: "reporter_created_at" },
        // Le segnalazioni chiuse si cancellano da sole dopo CLOSED_REPORT_RETENTION_DAYS.
        // Quelle aperte hanno resolved_at null, che il TTL ignora: non scadono mai.
        {
            key: { resolved_at: 1 },
            name: "closed_reports_ttl",
            expireAfterSeconds: CLOSED_REPORT_RETENTION_DAYS * 24 * 60 * 60
        }
    ]);
    await moderationLogCollection.createIndexes([
        { key: { created_at: -1 }, name: "created_at" },
        { key: { target_id: 1, created_at: -1 }, name: "target_created_at" },
        { key: { actor_id: 1, created_at: -1 }, name: "actor_created_at" }
    ]);
}

// Si connette e verifica che il server risponda davvero (connect da solo può riuscire troppo presto)
export async function connectMongo() {
    await client.connect();
    await client.db("admin").command({ ping: 1 });
    await ensureIndexes();
}
