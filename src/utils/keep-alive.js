// Esegue una chiamata lunga (es. Gemini) tenendo viva la connessione HTTP.
// Gli header partono subito con status 200 e ogni 5 secondi viene inviato uno spazio
// (gli spazi iniziali sono validi in JSON); alla fine si invia { status, response } o { status: 500, error }.
export async function respondWithKeepAlive(request, response, work) {
    // Disabilita il timeout di inattività sul socket Node/Express
    request.setTimeout(0);
    response.setTimeout(0);

    // 1. Invia subito gli header e disabilita il buffering dei proxy (es. Nginx)
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "no-cache, no-transform");
    response.setHeader("X-Accel-Buffering", "no");
    response.flushHeaders();

    // 2. Mantiene viva la connessione inviando 1 byte ogni 5 secondi
    const keepAliveInterval = setInterval(() => {
        if (!response.writableEnded) {
            response.write(" ");
        }
    }, 5000);

    try {
        const output = await work();
        // 3. Chiude lo stream con il JSON finale (che verrà unito agli spazi iniziali)
        response.end(JSON.stringify({ status: 200, response: output }));
    } catch (error) {
        console.error("Errore Gemini:", error);
        // Dopo flushHeaders() lo status HTTP 200 è già stato inviato: l'errore va nel corpo
        if (!response.writableEnded) {
            response.end(JSON.stringify({ status: 500, error: error.message }));
        }
    } finally {
        clearInterval(keepAliveInterval);
    }
}
