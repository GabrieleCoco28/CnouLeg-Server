import sql from "mssql";

// Le route usano il pool globale di mssql (new sql.Request()), aperto da connectMssql
if (!process.env.MSSQL_CONN) {
    throw new Error("MSSQL_CONN non impostata: aggiungila al file .env");
}

sql.on("error", err => console.error("MSSQL: errore del pool:", err.message));

export async function connectMssql() {
    await sql.connect(process.env.MSSQL_CONN);
}
