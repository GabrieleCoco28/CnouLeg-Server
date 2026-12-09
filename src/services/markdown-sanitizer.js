/**
 * Sanitizzazione del markdown delle note prima di salvarlo.
 *
 * Il markdown resta markdown: si modificano solo i pezzi pericolosi, il resto
 * (testo, formule, codice, diagrammi Mermaid) resta identico al carattere.
 * - HTML grezzo: restano i tag di formattazione (allowlist) con attributi sicuri;
 *   spariscono script, gestori di eventi (onerror, onclick…), iframe/object/embed,
 *   moduli, <style>, SVG/MathML scritti a mano e gli stili che sovrappongono
 *   elementi alla pagina o caricano risorse esterne.
 * - Link e immagini: solo http(s), mailto, tel, percorsi relativi e #ancore
 *   (più data:image raster per le immagini); un link javascript: diventa testo.
 *
 * Il testo viene letto come lo legge il client web: marked 16 con GFM, le regole
 * $...$ / $$...$$ di marked-katex-extension (opzione nonStandard) e l'indentazione
 * comune tolta come fa ngx-markdown. Il client ripulisce comunque l'HTML finale con
 * DOMPurify: questa è una seconda difesa, che vale anche per client vecchi o diversi.
 */
import { Marked } from "marked";
import { Tokenizer } from "htmlparser2";
import { decodeHTML } from "entities";

/** Il markdown contiene HTML pericoloso che non si è riusciti a ripulire */
export class UnsafeMarkdownError extends Error { }

// ---------------------------------------------------------------------------
// Lettura del markdown (come il client)
// ---------------------------------------------------------------------------

// Regole di marked-katex-extension 5.x con nonStandard: true (vedi app.module.ts del client)
const INLINE_MATH = /^(\${1,2})(?!\$)((?:\\.|[^\\\n])*?(?:\\.|[^\\\n\$]))\1/;
const BLOCK_MATH = /^(\${1,2})\n((?:\\[^]|[^\\])+?)\n\1(?:\n|$)/;

const marked = new Marked({ gfm: true });
marked.use({
    extensions: [
        {
            name: "inlineKatex",
            level: "inline",
            // Copiata così com'è: dopo il primo "$" che non apre una formula restituisce
            // l'indice rispetto al testo già accorciato, e il client fa lo stesso
            start(src) {
                let indexSrc = src;
                while (indexSrc) {
                    const index = indexSrc.indexOf("$");
                    if (index === -1) return;
                    if (indexSrc.substring(index).match(INLINE_MATH)) return index;
                    indexSrc = indexSrc.substring(index + 1).replace(/^\$+/, "");
                }
            },
            tokenizer(src) {
                const match = src.match(INLINE_MATH);
                if (match) return { type: "inlineKatex", raw: match[0], text: match[2] };
            },
        },
        {
            name: "blockKatex",
            level: "block",
            tokenizer(src) {
                const match = src.match(BLOCK_MATH);
                if (match) return { type: "blockKatex", raw: match[0], text: match[2] };
            },
        },
    ],
});

/** Come trimIndentation di ngx-markdown: toglie a ogni riga l'indentazione della prima riga non vuota */
function trimIndentation(markdown) {
    let indentStart;
    return markdown.split("\n").map((line) => {
        let lineIndentStart = indentStart;
        if (line.length > 0) {
            lineIndentStart = isNaN(lineIndentStart)
                ? line.search(/\S|$/)
                : Math.min(line.search(/\S|$/), lineIndentStart);
        }
        if (isNaN(indentStart)) indentStart = lineIndentStart;
        return lineIndentStart ? line.substring(lineIndentStart) : line;
    }).join("\n");
}

// ---------------------------------------------------------------------------
// Indirizzi
// ---------------------------------------------------------------------------

const SAFE_SCHEMES = new Set(["http", "https", "mailto", "tel"]);
const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);/;

/**
 * Indirizzo sicuro per un link o un'immagine. Le entità (&#106;avascript:) vengono
 * decodificate e spazi e caratteri di controllo tolti, come fanno i browser.
 */
function isSafeUrl(url, { image = false } = {}) {
    const normalized = decodeHTML(String(url)).replace(/[\u0000- \u007f-\u009f]/g, "").toLowerCase();
    const scheme = normalized.match(/^([a-z][a-z0-9+.-]*):/)?.[1];
    if (!scheme) return true; // percorso relativo, #ancora o //host
    if (SAFE_SCHEMES.has(scheme)) return true;
    return image && SAFE_DATA_IMAGE.test(normalized);
}

// ---------------------------------------------------------------------------
// HTML grezzo
// ---------------------------------------------------------------------------

const ALLOWED_TAGS = new Set([
    "a", "abbr", "b", "bdi", "bdo", "big", "blockquote", "br", "caption", "center", "cite", "code",
    "col", "colgroup", "dd", "del", "details", "dfn", "div", "dl", "dt", "em", "figcaption", "figure",
    "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd", "li", "mark", "ol", "p",
    "pre", "q", "rp", "rt", "ruby", "s", "samp", "small", "span", "strike", "strong", "sub", "summary",
    "sup", "table", "tbody", "td", "tfoot", "th", "thead", "time", "tr", "tt", "u", "ul", "var", "wbr",
    "audio", "video", "source",
]);
const VOID_TAGS = new Set(["br", "col", "hr", "img", "source", "wbr"]);
// Tolti insieme al contenuto, che non è testo da mostrare (codice, documenti incorporati, SVG…)
const DROP_WITH_CONTENT = new Set([
    "script", "style", "template", "iframe", "frame", "frameset", "object", "embed", "applet",
    "noscript", "noembed", "noframes", "textarea", "title", "xmp", "select", "svg", "math",
]);

const GLOBAL_ATTRIBUTES = ["id", "title", "lang", "dir", "align", "style"];
const CELL_ATTRIBUTES = ["colspan", "rowspan", "valign", "width", "height"];
const TAG_ATTRIBUTES = {
    a: ["href", "name"],
    img: ["src", "alt", "width", "height"],
    video: ["src", "poster", "controls", "width", "height", "loop", "muted", "playsinline", "preload"],
    audio: ["src", "controls", "loop", "muted", "preload"],
    source: ["src", "type"],
    table: ["border", "cellpadding", "cellspacing", "width"],
    td: CELL_ATTRIBUTES,
    th: [...CELL_ATTRIBUTES, "scope"],
    col: ["span", "width"],
    colgroup: ["span", "width"],
    ol: ["start", "reversed", "type"],
    ul: ["type"],
    li: ["value"],
    details: ["open"],
    font: ["color", "face", "size"],
    time: ["datetime"],
    q: ["cite"],
    blockquote: ["cite"],
    del: ["cite", "datetime"],
    ins: ["cite", "datetime"],
};
const URL_ATTRIBUTES = new Set(["href", "src", "poster", "cite"]);
// id e name per le ancore (<span id="nota1">): niente caratteri strani
const SAFE_ID = /^[\p{L}\p{N}_:.-]{1,100}$/u;

// Stili in linea: proprietà di aspetto, mai di posizione (sovrapposizioni alla pagina)
const ALLOWED_STYLE_PROPERTIES = new Set([
    "color", "background-color", "text-align", "text-decoration", "text-decoration-line",
    "text-decoration-color", "text-decoration-style", "font-weight", "font-style", "font-size",
    "font-family", "font-variant", "vertical-align", "line-height", "letter-spacing", "white-space",
    "width", "height", "max-width", "max-height", "min-width", "min-height",
    "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
    "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
    "border", "border-top", "border-right", "border-bottom", "border-left", "border-color",
    "border-style", "border-width", "border-radius", "border-collapse", "display", "float", "clear",
    "list-style-type", "opacity",
]);
const SAFE_STYLE_VALUE = /^[\p{L}\p{N}\s#%.,()'"+!-]*$/u;
const BLOCKED_STYLE_VALUE = /url\s*\(|image-set|expression|javascript|@import/i;

/** Stile ripulito; stringa vuota se non resta nulla */
function cleanStyle(css) {
    // Commenti ed escape CSS servono solo a nascondere proprietà e valori: lo stile si toglie
    if (/\/\*|\\|</.test(css)) return "";
    return css.split(";")
        .map((declaration) => {
            const colon = declaration.indexOf(":");
            if (colon === -1) return null;
            const property = declaration.slice(0, colon).trim().toLowerCase();
            const value = declaration.slice(colon + 1).trim();
            if (!ALLOWED_STYLE_PROPERTIES.has(property) || !value) return null;
            if (!SAFE_STYLE_VALUE.test(value) || BLOCKED_STYLE_VALUE.test(value)) return null;
            return `${property}: ${value}`;
        })
        .filter(Boolean)
        .join("; ");
}

/** Valore dell'attributo da tenere (non decodificato, come scritto), oppure null */
function cleanAttribute(tag, name, rawValue) {
    const allowed = GLOBAL_ATTRIBUTES.includes(name) || TAG_ATTRIBUTES[tag]?.includes(name);
    if (!allowed) return null;
    const value = decodeHTML(rawValue);
    if (URL_ATTRIBUTES.has(name)) return isSafeUrl(value, { image: name !== "href" && name !== "cite" }) ? rawValue : null;
    if (name === "id" || name === "name") return SAFE_ID.test(value) ? rawValue : null;
    if (name === "style") return cleanStyle(value) || null;
    return rawValue;
}

// Anche < e > come entità: un valore come title="</noscript><img onerror=…>" resta
// testo anche se un parser lo legge in un altro contesto (mutation XSS)
const escapeAttribute = (value) => value.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Divide un pezzo di HTML in tag e testo come il tokenizer di un browser, ma
 * senza costruire l'albero: un token di marked può contenere un'apertura senza
 * chiusura o una chiusura senza apertura (es. "</details>" da solo), e vanno
 * tenute entrambe. Il contenuto di <script>, <style>, <textarea> e <title> è
 * testo fino alla chiusura, come nei browser. Commenti, <!DOCTYPE>, <?xml …?>
 * e CDATA non vengono restituiti. Valori degli attributi non decodificati.
 */
function tokenizeHtml(fragment) {
    const parts = [];
    let tag = null;
    let attributeName = null;
    let attributeValue = "";
    const slice = (start, end) => fragment.slice(start, end);

    const tokenizer = new Tokenizer({ decodeEntities: false }, {
        onopentagname(start, end) {
            tag = { type: "open", name: slice(start, end).toLowerCase(), attributes: [] };
        },
        onattribname(start, end) {
            attributeName = slice(start, end).toLowerCase();
            attributeValue = "";
        },
        onattribdata(start, end) {
            attributeValue += slice(start, end);
        },
        onattribend() {
            // Attributo ripetuto: vale il primo, come nei browser
            if (!tag.attributes.some(([name]) => name === attributeName)) tag.attributes.push([attributeName, attributeValue]);
        },
        onopentagend() {
            parts.push(tag);
        },
        onselfclosingtag() {
            parts.push(tag);
        },
        onclosetag(start, end) {
            parts.push({ type: "close", name: slice(start, end).toLowerCase() });
        },
        ontext(start, end) {
            parts.push({ type: "text", text: slice(start, end) });
        },
        onattribentity() { },
        ontextentity() { },
        oncdata() { },
        oncomment() { },
        ondeclaration() { },
        onprocessinginstruction() { },
        onend() { },
    });
    tokenizer.write(fragment);
    tokenizer.end();
    return parts;
}

/**
 * Ripulisce un pezzo di HTML grezzo (un token di marked). Ogni tag viene
 * ricostruito da zero con i soli attributi ammessi; il testo resta com'è, con
 * "<" sempre come &lt;. Il risultato è stabile: ripulirlo di nuovo non lo cambia.
 */
function sanitizeHtml(fragment) {
    let output = "";
    let dropping = null; // elemento di cui si sta togliendo anche il contenuto
    let dropDepth = 0;

    for (const part of tokenizeHtml(fragment)) {
        if (dropping) {
            if (part.name === dropping) dropDepth += part.type === "open" ? 1 : part.type === "close" ? -1 : 0;
            if (dropDepth === 0) dropping = null;
            continue;
        }
        if (part.type === "text") {
            output += part.text.replace(/</g, "&lt;");
        } else if (DROP_WITH_CONTENT.has(part.name)) {
            // <embed> e <frame> non hanno chiusura: si toglie solo il tag
            if (part.type === "open" && part.name !== "embed" && part.name !== "frame") {
                dropping = part.name;
                dropDepth = 1;
            }
        } else if (!ALLOWED_TAGS.has(part.name)) {
            // Tag sconosciuto o non ammesso: sparisce il tag, il contenuto resta
        } else if (part.type === "close") {
            if (!VOID_TAGS.has(part.name)) output += `</${part.name}>`;
        } else {
            let tag = `<${part.name}`;
            for (const [attribute, rawValue] of part.attributes) {
                const value = cleanAttribute(part.name, attribute, rawValue);
                if (value !== null) tag += ` ${attribute}="${escapeAttribute(value)}"`;
            }
            output += `${tag}>`;
        }
    }
    return output;
}

/** HTML chiaramente malevolo (non solo tag sconosciuti): usato per il testo delle formule */
function hasDangerousHtml(text) {
    return tokenizeHtml(text).some((part) =>
        part.type === "open" && (
            DROP_WITH_CONTENT.has(part.name) ||
            part.attributes.some(([name, value]) =>
                name.startsWith("on") || name === "style" ||
                (URL_ATTRIBUTES.has(name) && !isSafeUrl(value, { image: true })))
        ));
}

// ---------------------------------------------------------------------------
// Sostituzioni nel markdown
// ---------------------------------------------------------------------------

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Trova le modifiche da fare: { raw, replacement } nell'ordine del documento.
 * raw è il testo del token come lo vede marked (dentro citazioni ed elenchi
 * senza i ">" e i rientri, che la ricerca nel testo originale tollera).
 */
function findEdits(markdown) {
    const tokens = marked.lexer(trimIndentation(markdown));
    const edits = [];
    const replaced = new Set(); // token già sostituiti per intero: i figli non contano più
    const markChildren = (token) => {
        for (const child of token.tokens ?? []) {
            replaced.add(child);
            markChildren(child);
        }
    };

    marked.walkTokens(tokens, (token) => {
        if (replaced.has(token)) return;
        let replacement = null;
        switch (token.type) {
            case "html":
                replacement = sanitizeHtml(token.raw);
                break;
            case "link":
                // Un link non sicuro resta come testo
                if (!isSafeUrl(token.href)) replacement = token.text;
                break;
            case "image":
                if (!isSafeUrl(token.href, { image: true })) replacement = token.text;
                break;
            case "def":
                // [1]: javascript:…  la definizione sparisce, i link che la usano restano testo
                if (!isSafeUrl(token.href, { image: true })) replacement = "";
                break;
            case "inlineKatex":
            case "blockKatex":
                // KaTeX mostra le formule come testo; ma se il client non le riconoscesse
                // come formule, un tag malevolo diventerebbe HTML: si toglie anche qui
                if (hasDangerousHtml(token.text)) replacement = sanitizeHtml(token.raw);
                break;
        }
        if (replacement !== null && replacement !== token.raw) {
            edits.push({ raw: token.raw, replacement });
            markChildren(token);
        }
    });
    return edits;
}

/**
 * Applica le modifiche al testo originale, cercando ogni pezzo dopo il precedente.
 * Nel testo gli a capo di un token possono essere seguiti da ">" e rientri (citazioni,
 * elenchi, indentazione comune): si cercano anche quelli e si rimettono, nello stesso
 * ordine, dopo gli a capo della sostituzione.
 */
function applyEdits(markdown, edits) {
    let result = markdown;
    let cursor = 0;
    for (const { raw, replacement } of edits) {
        const pattern = new RegExp(escapeRegExp(raw).replace(/\n/g, "\\n([ \\t>]*)"), "g");
        pattern.lastIndex = cursor;
        const match = pattern.exec(result);
        if (!match) continue; // non trovato: lo segnala il controllo successivo
        const prefixes = match.slice(1);
        let line = 0;
        const restored = replacement.replace(/\n/g, () => `\n${prefixes[Math.min(line++, prefixes.length - 1)] ?? ""}`);

        // Un "<" rimasto aperto subito prima (es. "<scr" in "<scr<script>ipt>") si salderebbe
        // con il testo dopo il pezzo tolto formando un tag nuovo: diventa &lt;
        let start = match.index;
        let before = result.slice(0, start);
        const open = before.slice(before.lastIndexOf("\n") + 1).match(/<[^<>]*$/);
        if (open) {
            const at = start - open[0].length;
            before = `${before.slice(0, at)}&lt;${before.slice(at + 1)}`;
            start += 3;
        }
        result = before + restored + result.slice(match.index + match[0].length);
        cursor = start + restored.length;
    }
    return result;
}

// ---------------------------------------------------------------------------
// Riferimenti agli allegati
// ---------------------------------------------------------------------------

// Destinazione dopo "](" in un link o un'immagine: <con spazi> oppure senza spazi, con
// parentesi bilanciate. Dopo "]:" in una definizione: <con spazi> oppure senza spazi
const INLINE_DESTINATION = /\]\(\s*(<[^<>\n]*>|[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*)/g;
const DEF_DESTINATION = /\]:\s*(<[^<>\n]*>|\S+)/;

/**
 * Nome dell'allegato scritto in una destinazione, come lo legge il client: senza <>,
 * senza gli escape del markdown, decodificato (se la codifica è valida) e senza "./".
 */
function referencedName(destination) {
    let name = destination.startsWith("<") && destination.endsWith(">") ? destination.slice(1, -1) : destination;
    name = name.replace(/\\([!-/:-@[-`{-~])/g, "$1");
    try {
        name = decodeURIComponent(name);
    } catch {
        // codifica non valida: vale il testo così com'è
    }
    return name.startsWith("./") ? name.slice(2) : name;
}

/**
 * Nome di un allegato come destinazione nel markdown, come lo scrive il client:
 * encodeURIComponent più le parentesi, che altrimenti chiuderebbero il link
 */
export function attachmentReference(name) {
    return encodeURIComponent(name).replace(/[()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Sostituisce nel raw la destinazione trovata da match con il nome finale (o lo lascia com'è) */
function replaceDestination(raw, match, renames) {
    const finalName = renames.get(referencedName(match[1]));
    if (finalName === undefined) return raw;
    const start = match.index + match[0].length - match[1].length;
    return raw.slice(0, start) + attachmentReference(finalName) + raw.slice(start + match[1].length);
}

/**
 * Raw di un link o di un'immagine con la destinazione riscritta. La destinazione del
 * token è l'ultima: prima, nel testo di un link, possono esserci delle immagini
 * ([![a](foto.jpg)](foto.jpg)), che vengono riscritte per prime con la loro regola.
 */
function renameInlineReference(token, renames) {
    let raw = token.raw;
    if (token.type === "link") {
        let cursor = 0;
        marked.walkTokens(token.tokens ?? [], (child) => {
            if (child.type !== "image") return;
            const at = raw.indexOf(child.raw, cursor);
            if (at === -1) return;
            const renamed = renameInlineReference(child, renames);
            raw = raw.slice(0, at) + renamed + raw.slice(at + child.raw.length);
            cursor = at + renamed.length;
        });
    }
    const matches = [...raw.matchAll(INLINE_DESTINATION)];
    if (matches.length === 0) return raw; // riferimento ([a][r]) o link automatico
    return replaceDestination(raw, matches.at(-1), renames);
}

/**
 * Riscrive nel markdown i riferimenti agli allegati salvati con un nome diverso da quello
 * ricevuto. renames: Map nome ricevuto -> nome finale, solo per i nomi non ambigui (vedi
 * services/note-attachments.js). Vale per immagini (![a](nome)), link ([a](nome)) e
 * definizioni ([r]: nome), con la destinazione scritta in qualsiasi forma (nome codificato,
 * ./nome, <nome>); il codice non viene toccato, l'HTML grezzo (<img src>) nemmeno.
 *
 * Cambia solo la destinazione, scritta come attachmentReference(nome finale): testo
 * alternativo, titolo e formattazione restano identici. Se non c'è niente da cambiare
 * restituisce il testo così com'è. Il risultato resta sicuro anche dopo la sanitizzazione:
 * il nome inserito è codificato e non contiene né HTML né parentesi.
 */
export function renameAttachmentReferences(markdown, renames) {
    if (typeof markdown !== "string" || markdown === "" || renames.size === 0) return markdown;

    const current = markdown.replace(/\r\n?/g, "\n");
    const tokens = marked.lexer(trimIndentation(current));
    const edits = [];
    const handled = new Set(); // immagini dentro un link, già riscritte con il link
    marked.walkTokens(tokens, (token) => {
        if (handled.has(token)) return;
        let replacement = token.raw;
        if (token.type === "image" || token.type === "link") {
            replacement = renameInlineReference(token, renames);
            marked.walkTokens(token.tokens ?? [], (child) => handled.add(child));
        } else if (token.type === "def") {
            const match = token.raw.match(DEF_DESTINATION);
            if (match) replacement = replaceDestination(token.raw, match, renames);
        }
        if (replacement !== token.raw) edits.push({ raw: token.raw, replacement });
    });
    return edits.length === 0 ? markdown : applyEdits(current, edits);
}

const MAX_PASSES = 4;

/**
 * Restituisce il markdown ripulito (lo stesso testo se non c'era nulla da togliere).
 * Dopo ogni giro il testo viene riletto: si finisce solo quando non resta niente
 * da togliere. Lancia UnsafeMarkdownError se dopo MAX_PASSES giri resta qualcosa.
 */
export function sanitizeMarkdown(markdown) {
    if (typeof markdown !== "string" || markdown === "") return markdown;
    let current = markdown.replace(/\r\n?/g, "\n");
    for (let pass = 0; pass < MAX_PASSES; pass++) {
        const edits = findEdits(current);
        if (edits.length === 0) return pass === 0 ? markdown : current;
        current = applyEdits(current, edits);
    }
    if (findEdits(current).length > 0) throw new UnsafeMarkdownError();
    return current;
}
