import jsSha512 from "js-sha512";

// Estrae sha512 in modo sicuro dall'export CommonJS del pacchetto
const sha512 = jsSha512.sha512 || jsSha512;

// Hash salvato in MSSQL (colonna hash_password). SHA-512 semplice, senza sale:
// passare a bcrypt/argon2 richiederà di aggiornare gli hash esistenti al login
export function hashPassword(password) {
    return sha512(password);
}
