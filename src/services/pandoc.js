// Conversione documenti -> Markdown tramite il container pandoc (pandoc-server)

const PANDOC_URL = process.env.PANDOC_URL || "http://pandoc:3030";
// Formato di output: Markdown in stile GitHub, senza HTML grezzo e con la matematica come $...$
const PANDOC_OUTPUT_FORMAT = "gfm-raw_html-tex_math_gfm+tex_math_dollars";
// Formati accettati: estensione -> formato di input di pandoc.
// I formati binari (zip) vanno inviati a pandoc-server in base64, quelli di testo così come sono.
export const PANDOC_INPUT_FORMATS = {
    ".docx": { from: "docx", binary: true },
    ".odt": { from: "odt", binary: true },
    ".epub": { from: "epub", binary: true },
    ".rtf": { from: "rtf", binary: false },
    // Excel: ogni foglio diventa un titolo seguito da una tabella
    ".xlsx": { from: "xlsx", binary: true },
    // PowerPoint: ogni slide diventa un titolo con il suo testo
    ".pptx": { from: "pptx", binary: true },
    // Notebook Jupyter: celle Markdown, codice e output testuali
    ".ipynb": { from: "ipynb", binary: false },
    // LaTeX: le formule restano $...$
    ".tex": { from: "latex", binary: false },
    // Typst: le formule vengono convertite in LaTeX ($...$)
    ".typ": { from: "typst", binary: false },
};

/**
 * Converte il documento nel formato indicato (un valore di PANDOC_INPUT_FORMATS).
 * Restituisce { output } se riesce, { error } se pandoc non riesce a convertirlo;
 * lancia un errore se pandoc-server non è raggiungibile.
 */
export async function convertWithPandoc(buffer, format) {
    const pandocResponse = await fetch(PANDOC_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({
            text: buffer.toString(format.binary ? "base64" : "utf8"),
            from: format.from,
            to: PANDOC_OUTPUT_FORMAT
        }),
        signal: AbortSignal.timeout(70 * 1000)
    });

    if (!pandocResponse.ok) {
        throw new Error(`pandoc-server responded with HTTP ${pandocResponse.status}`);
    }

    // pandoc-server risponde 200 anche quando la conversione fallisce, con { error: "..." }
    return pandocResponse.json();
}
