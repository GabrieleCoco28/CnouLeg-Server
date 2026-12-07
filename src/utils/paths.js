import path from "node:path";

// Risolve un percorso richiesto restando dentro baseDir, impedendo il path traversal.
// Ritorna il percorso assoluto sicuro, oppure null se esce dalla cartella o è malformato.
export function resolveWithin(baseDir, relativePath) {
    let decoded;
    try {
        decoded = decodeURIComponent(relativePath);
    } catch {
        return null; // codifica percentuale non valida
    }
    if (decoded.includes("\0")) return null; // byte NUL
    const target = path.normalize(path.join(baseDir, decoded));
    if (target !== baseDir && !target.startsWith(baseDir + path.sep)) return null;
    return target;
}
