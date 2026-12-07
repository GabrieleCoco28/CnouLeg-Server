// Avvio dell'API CnouLeg: carica la configurazione, attende i database e apre il server HTTPS.
// Il codice dell'applicazione è in src/ (route, middleware, servizi, accesso ai database).

// Prima di ogni altro import: i moduli leggono process.env appena vengono caricati
import "dotenv/config";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { app } from "./src/app.js";
import { CERTS_DIR, HTTPS_PORT } from "./src/config.js";
import { connectMongo } from "./src/db/mongo.js";
import { connectMssql } from "./src/db/mssql.js";
import { connectWithRetry } from "./src/utils/connect-with-retry.js";

const options = {
    key: fs.readFileSync(path.join(CERTS_DIR, 'cochome.ddns.net-key.pem')),
    cert: fs.readFileSync(path.join(CERTS_DIR, 'cochome.ddns.net-chain.pem')),
};

// L'API si mette in ascolto solo quando entrambi i database rispondono
await Promise.all([
    connectWithRetry("MSSQL", connectMssql),
    connectWithRetry("MongoDB", connectMongo),
]);

https.createServer(options, app).listen(HTTPS_PORT, () => {
    console.log("Server in ascolto");
});
