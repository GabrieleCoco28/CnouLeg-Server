import { ObjectId } from "mongodb";

/** Converte un id ricevuto dal client in ObjectId; null se non è un id valido (24 cifre esadecimali) */
export function parseObjectId(value) {
    return typeof value === "string" && /^[0-9a-f]{24}$/i.test(value)
        ? ObjectId.createFromHexString(value)
        : null;
}
