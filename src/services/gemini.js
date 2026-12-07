// Conversioni in Markdown con Gemini: foto di appunti e documenti PDF
import { GoogleGenAI } from "@google/genai";
import { IMAGES_SYSTEM_PROMPT, PDF_SYSTEM_PROMPT } from "./prompts.js";

const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_KEY,
    httpOptions: {
        apiVersion: "v1beta"
    }
});

// Modello e configurazione condivisi dalle immagini e dai PDF
const GEMINI_MODEL = "gemini-3.5-flash-lite";
const GEMINI_GENERATION_CONFIG = { thinking_level: "high" };

async function generateMarkdown(systemInstruction, input) {
    const interaction = await ai.interactions.create({
        model: GEMINI_MODEL,
        system_instruction: systemInstruction,
        input,
        generation_config: GEMINI_GENERATION_CONFIG
    });
    return interaction.output_text;
}

// Trascrive le foto (file di multer in memoria), inviate a Gemini nell'ordine in cui sono state caricate
export function transcribeImages(files) {
    const images = files.map(file => ({
        type: "image",
        data: file.buffer.toString("base64"),
        mime_type: file.mimetype
    }));
    return generateMarkdown(IMAGES_SYSTEM_PROMPT, images);
}

// Converte un PDF (già controllato dal chiamante: firma, dimensione e pagine)
export function convertPdf(buffer) {
    return generateMarkdown(PDF_SYSTEM_PROMPT, [
        { type: "document", data: buffer.toString("base64"), mime_type: "application/pdf" }
    ]);
}
