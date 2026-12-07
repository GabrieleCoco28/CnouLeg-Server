// Riprova una connessione finché il servizio non risponde.
// Serve perché, al riavvio di Docker, i container ripartono tutti insieme ignorando depends_on.
export async function connectWithRetry(name, connect, { attempts = 40, delayMs = 3000 } = {}) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            await connect();
            console.log(`${name}: connesso`);
            return;
        } catch (err) {
            console.log(`${name}: non ancora pronto (tentativo ${attempt}/${attempts}): ${err.message}`);
            if (attempt === attempts) throw new Error(`${name}: impossibile connettersi`);
            await new Promise(resolve => setTimeout(resolve, delayMs));
        }
    }
}
