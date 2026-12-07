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

// Si connette e verifica che il server risponda davvero (connect da solo può riuscire troppo presto)
export async function connectMongo() {
    await client.connect();
    await client.db("admin").command({ ping: 1 });
}
