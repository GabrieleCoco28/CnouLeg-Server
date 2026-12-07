// Conversione CSV/TSV -> tabella Markdown (GFM).
// Non usa pandoc perché il suo lettore CSV accetta solo la virgola e l'UTF-8,
// mentre Excel in italiano esporta con ";" e spesso in Windows-1252.

const BOM_UTF8 = [0xef, 0xbb, 0xbf];
// Separatori provati sui file .csv, in ordine di preferenza a parità di punteggio
const CSV_DELIMITERS = [";", ",", "\t", "|"];
// Righe usate per indovinare il separatore
const SNIFF_RECORDS = 20;

/**
 * Decodifica il file: UTF-8 (con o senza BOM), UTF-16 con BOM
 * (il "Testo Unicode" di Excel) e, se non è UTF-8 valido, Windows-1252.
 */
function decodeText(buffer) {
    if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder("utf-16le").decode(buffer.subarray(2));
    if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder("utf-16be").decode(buffer.subarray(2));
    if (BOM_UTF8.every((byte, i) => buffer[i] === byte)) buffer = buffer.subarray(3);
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
        return new TextDecoder("windows-1252").decode(buffer);
    }
}

/**
 * Legge i record secondo RFC 4180: campi tra virgolette con "" per le virgolette,
 * a capo dentro le virgolette; accetta \r\n, \n e \r come fine riga.
 * Si ferma dopo maxRecords record (per indovinare il separatore).
 */
function parseRecords(text, delimiter, maxRecords = Infinity) {
    const records = [];
    let record = [];
    let field = "";
    let inQuotes = false;
    let i = 0;

    const endField = () => { record.push(field); field = ""; };
    const endRecord = () => { endField(); records.push(record); record = []; };

    while (i < text.length && records.length < maxRecords) {
        const char = text[i];
        if (inQuotes) {
            if (char === '"') {
                if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
                inQuotes = false;
            } else {
                field += char;
            }
            i++;
            continue;
        }
        if (char === '"' && field === "") {
            inQuotes = true;
        } else if (char === delimiter) {
            endField();
        } else if (char === "\r" || char === "\n") {
            endRecord();
            if (char === "\r" && text[i + 1] === "\n") i++;
        } else {
            field += char;
        }
        i++;
    }
    // Ultimo record senza a capo finale (anche se le virgolette non sono state chiuse)
    if (records.length < maxRecords && (field !== "" || record.length > 0)) endRecord();
    return records;
}

/**
 * Sceglie il separatore che dà lo stesso numero di colonne (più di una)
 * sul maggior numero di righe iniziali.
 */
function detectDelimiter(text) {
    let best = { delimiter: CSV_DELIMITERS[0], score: -1 };
    for (const delimiter of CSV_DELIMITERS) {
        const records = parseRecords(text, delimiter, SNIFF_RECORDS).filter((r) => r.some((f) => f.trim() !== ""));
        if (records.length === 0) continue;
        const columns = records[0].length;
        if (columns < 2) continue;
        const consistent = records.filter((r) => r.length === columns).length;
        // Prima la coerenza tra le righe, poi il numero di colonne
        const score = consistent * 1000 + Math.min(columns, 999);
        if (score > best.score) best = { delimiter, score };
    }
    return best.delimiter;
}

// Caratteri che il Markdown (o KaTeX/HTML nel client) interpreterebbe: il contenuto
// delle celle è testo, non markup, quindi vanno mostrati così come sono
const MARKDOWN_SPECIAL = /[\\`*_[\]<>$|~]/g;

function escapeCell(value) {
    return value
        .trim()
        .replace(MARKDOWN_SPECIAL, (char) => `\\${char}`)
        // Una cella non può andare a capo: l'a capo diventa <br>
        .replace(/[ \t]*(?:\r\n|\r|\n)[ \t]*/g, "<br>");
}

/** Tabella GFM: la prima riga fa da intestazione */
function toMarkdownTable(rows) {
    const line = (cells) => `| ${cells.join(" | ")} |`;
    const [header, ...body] = rows;
    return [
        line(header),
        line(header.map(() => "---")),
        ...body.map(line),
    ].join("\n") + "\n";
}

/**
 * Converte un CSV o TSV in una tabella Markdown.
 * delimiter: "\t" per i .tsv, null per indovinarlo (.csv).
 * Restituisce "" se il file non contiene dati.
 */
export function csvToMarkdown(buffer, delimiter = null) {
    const text = decodeText(buffer);
    // Excel può scrivere "sep=;" come prima riga per indicare il separatore
    const sepLine = text.match(/^sep=(.)\r?\n/);
    const body = sepLine ? text.slice(sepLine[0].length) : text;
    const records = parseRecords(body, delimiter ?? sepLine?.[1] ?? detectDelimiter(body));

    // Togli le righe vuote (Excel esporta anche ";;;;") e le colonne vuote in fondo
    const rows = records
        .map((record) => record.map(escapeCell))
        .filter((cells) => cells.some((cell) => cell !== ""));
    if (rows.length === 0) return "";

    let columns = 0;
    for (const cells of rows) {
        const lastFilled = cells.findLastIndex((cell) => cell !== "");
        columns = Math.max(columns, lastFilled + 1);
    }
    // Tutte le righe con lo stesso numero di celle
    const table = rows.map((cells) => Array.from({ length: columns }, (_, i) => cells[i] ?? ""));
    return toMarkdownTable(table);
}
