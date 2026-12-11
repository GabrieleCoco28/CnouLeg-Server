/**
 * Regex che cerca il testo dato alla lettera, senza distinguere maiuscole e minuscole.
 * I caratteri speciali vengono preceduti da "\": il testo dell'utente non può diventare
 * parte della regex (con \Q...\E bastava un "\E" nel testo per uscire dal quoting).
 */
export function literalRegex(text) {
    return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
}
