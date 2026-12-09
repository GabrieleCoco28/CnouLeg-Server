import Express from "express";
import Cors from "cors";
import bodyParser from "body-parser";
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
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());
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
