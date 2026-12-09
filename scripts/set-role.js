// Assegna il ruolo nello staff a un account, dal server (è l'unico modo per nominare
// un amministratore; i moderatori si nominano anche dal pannello):
//
//   docker exec -it cnouleg-api node scripts/set-role.js <email> <user|moderator|admin>
//
// Stampa solo l'esito, senza dati dell'account.
import "dotenv/config";
import sql from "mssql";
import { roleValue } from "../src/services/staff.js";

const [email, roleName] = process.argv.slice(2);
const role = roleValue(roleName);
if (!email || role === undefined) {
    console.error("Uso: node scripts/set-role.js <email> <user|moderator|admin>");
    process.exit(1);
}

try {
    await sql.connect(process.env.MSSQL_CONN);
    // Un account bloccato non riceve ruoli: va prima sbloccato
    const result = await new sql.Request()
        .input("email", sql.NVarChar(255), email.trim().toLowerCase())
        .input("role", sql.TinyInt, role)
        .query(`UPDATE users SET staff_role = @role
                OUTPUT inserted._id
                WHERE email = @email AND (@role = 0 OR banned_until IS NULL OR banned_until <= SYSUTCDATETIME())`);
    if (result.recordset.length > 0) {
        console.log(`Ruolo aggiornato: ${roleName}.`);
    } else {
        console.error("Nessun account aggiornato: l'email non esiste o l'account è bloccato.");
        process.exitCode = 1;
    }
} catch (err) {
    console.error("Aggiornamento del ruolo non riuscito:", err.message);
    process.exitCode = 1;
} finally {
    await sql.close();
}
