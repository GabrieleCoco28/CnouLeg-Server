// Migrazione una tantum a bcrypt: imposta la password "cambiare" a tutti gli account.
// Gli hash precedenti (SHA-512) vengono prima copiati nella tabella users_sha512_backup,
// solo se non esiste già: rieseguendo lo script il backup originale non viene sovrascritto.
// Ogni account riceve un hash diverso (sale casuale), anche se la password è la stessa.
//
// Uso, nel container dell'API:  node scripts/reset-passwords.js
// Quando non serve più, il backup si elimina con: DROP TABLE dbo.users_sha512_backup
import "dotenv/config";
import sql from "mssql";
import { hashPassword } from "../src/utils/password.js";

const DEFAULT_PASSWORD = "cambiare";

if (!process.env.MSSQL_CONN) throw new Error("MSSQL_CONN non impostata");
await sql.connect(process.env.MSSQL_CONN);

const { recordset: accounts } = await sql.query("SELECT _id FROM dbo.users");
console.log(`Account da aggiornare: ${accounts.length}`);

// Prima gli hash (lenti), poi backup e aggiornamento in un'unica transazione
const hashes = [];
for (const { _id } of accounts) {
    hashes.push({ id: _id, hash: await hashPassword(DEFAULT_PASSWORD) });
}

const transaction = new sql.Transaction();
await transaction.begin();
try {
    await new sql.Request(transaction).query(`
        IF OBJECT_ID('dbo.users_sha512_backup', 'U') IS NULL
            SELECT _id, hash_password INTO dbo.users_sha512_backup FROM dbo.users`);

    let updated = 0;
    for (const { id, hash } of hashes) {
        const result = await new sql.Request(transaction)
            .input("id", sql.VarChar(50), id)
            .input("hash", sql.VarChar(128), hash)
            .query("UPDATE dbo.users SET hash_password = @hash WHERE _id = @id");
        updated += result.rowsAffected[0];
    }
    await transaction.commit();
    console.log(`Account aggiornati: ${updated}`);
} catch (err) {
    await transaction.rollback();
    throw err;
} finally {
    await sql.close();
}
