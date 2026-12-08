import bcrypt from "bcryptjs";

// Hash delle password con bcrypt (colonna hash_password in MSSQL, 60 caratteri).
// Il sale è casuale per ogni hash ed è salvato dentro l'hash stesso, insieme al costo.
// bcrypt considera solo i primi 72 byte della password.

// Costo 12 = 2^12 iterazioni: circa 0,2-0,3 s per hash, abbastanza lento per un attacco
// a forza bruta e accettabile per login e registrazione
const BCRYPT_COST = 12;

/** Hash bcrypt della password, con un sale nuovo */
export function hashPassword(password) {
    return bcrypt.hash(password, BCRYPT_COST);
}

/** true se la password corrisponde all'hash salvato */
export function verifyPassword(password, hash) {
    return bcrypt.compare(password, hash);
}
