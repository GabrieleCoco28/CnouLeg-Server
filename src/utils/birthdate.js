// Data di nascita dei profili: stringa "YYYY-MM-DD" (il formato del datepicker del client)

const OLDEST_BIRTHDATE = "1900-01-01";
// Il fuso più avanti è UTC+14: una data che lì è già "oggi" non è nel futuro per l'utente
const LATEST_TIMEZONE_OFFSET_MS = 14 * 60 * 60 * 1000;

/**
 * Controlla una data di nascita ricevuta dal client. Restituisce { value } con la data
 * da salvare, oppure { error } con il messaggio da mandare al client: formato diverso
 * da YYYY-MM-DD, data che non esiste (es. 2023-02-30), prima del 1900 o nel futuro.
 * "Oggi" è il giorno nel fuso più avanti del mondo, così chi è a UTC+1 dopo
 * mezzanotte può scegliere la data di oggi anche se a UTC è ancora ieri.
 */
export function parseBirthdate(input) {
    const value = typeof input === "string" ? input.trim() : "";
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return { error: "Invalid birthdate: use the YYYY-MM-DD format." };

    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
        return { error: "Invalid birthdate: this date does not exist." };
    }

    // Le stringhe YYYY-MM-DD si confrontano correttamente in ordine alfabetico
    const today = new Date(Date.now() + LATEST_TIMEZONE_OFFSET_MS).toISOString().slice(0, 10);
    if (value > today) return { error: "Invalid birthdate: it cannot be in the future." };
    if (value < OLDEST_BIRTHDATE) return { error: `Invalid birthdate: it cannot be before ${OLDEST_BIRTHDATE}.` };
    return { value };
}
