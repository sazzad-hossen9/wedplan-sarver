import { MongoClient } from "mongodb";
import { env } from "./env.js";

export const DB_NAME = env.DB_NAME;

const client = new MongoClient(env.DB_URI, {
  maxPoolSize: 10,
});

let connectPromise = null;
let db = client.db(DB_NAME);

export async function connectDB() {
  if (!connectPromise) {
    connectPromise = client
      .connect()
      .then(async () => {
        db = client.db(DB_NAME);
        await db.command({ ping: 1 });
        return db;
      })
      .catch((err) => {
        connectPromise = null;
        throw err;
      });
  }
  return connectPromise;
}

export function getDB() {
  return db;
}

// Better Auth stores users in the singular "user" collection
export const usersCollection = db.collection("user");
export const jwksCollection = db.collection("jwks");
export const servicesCollection = db.collection("services");
export const bookingsCollection = db.collection("bookings");
export const transactionsCollection = db.collection("transactions");

export async function closeDB() {
  connectPromise = null;
  await client.close();
}
