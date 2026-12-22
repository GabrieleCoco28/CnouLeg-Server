import Express from "express";
import compression from "compression";
import Cors from "cors";
import adminRoutes from "./routes/admin.js";
import aiRoutes from "./routes/ai.js";
import authRoutes from "./routes/auth.js";
import commentsRoutes from "./routes/comments.js";
import filesRoutes from "./routes/files.js";
import notesRoutes from "./routes/notes.js";
import ratingsRoutes from "./routes/ratings.js";
import reportsRoutes from "./routes/reports.js";
import usersRoutes from "./routes/users.js";

// Applicazione Express con tutti gli endpoint; il server HTTPS la avvia in index.js
export const app = Express();

// Query string annidate (es. include_id[]=...&include_id[]=...)
app.set('query parser', 'extended');

// Compressione (gzip/brotli) delle risposte di testo e JSON, comprese le note aperte.
// Immagini e video sono già compressi e vengono saltati da compression; le risposte
// lunghe di Gemini hanno Cache-Control: no-transform e vengono saltate anche loro, così
// gli spazi di keep-alive partono subito. Le risposte parziali (Range, 206) restano non
// compresse: comprimere solo il pezzo richiesto darebbe al client byte sbagliati.
app.use(compression({
    filter: (request, response) => !response.getHeader("Content-Range") && compression.filter(request, response)
}));

// Progetto universitario: immagini delle note, foto profilo e API fuori dai motori di ricerca
app.use((request, response, next) => {
    response.set("X-Robots-Tag", "noindex, nofollow");
    next();
});
// Corpi JSON e form (i parser inclusi in Express 5). Senza corpo, request.body è {}
// come con body-parser 1, così le route possono leggerne i campi senza controlli
app.use(Express.urlencoded({ extended: true }));
app.use(Express.json());
app.use((request, response, next) => {
    request.body ??= {};
    next();
});
app.use(Cors());

// Ogni router dichiara i propri percorsi completi (/api/..., /content/..., /profile_pics/...)
app.use(authRoutes);
app.use(usersRoutes);
app.use(notesRoutes);
app.use(commentsRoutes);
app.use(ratingsRoutes);
app.use(filesRoutes);
app.use(aiRoutes);
app.use(reportsRoutes);
app.use(adminRoutes);
