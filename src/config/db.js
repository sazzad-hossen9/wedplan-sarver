import { MongoClient } from "mongodb";
import { env } from "./env.js";

export const DB_NAME = env.DB_NAME;

const globalCache = globalThis.__wedplanMongoCache || {
  client: new MongoClient(env.DB_URI, {
    maxPoolSize: 10,
  }),
  connectPromise: null,
  indexesEnsured: false,
};
globalThis.__wedplanMongoCache = globalCache;

const client = globalCache.client;
let db = client.db(DB_NAME);

export async function ensureIndexes() {
  if (globalCache.indexesEnsured) return;
  globalCache.indexesEnsured = true;
  await Promise.all([
    servicesCollection.createIndex({ vendorId: 1, createdAt: -1 }),
    servicesCollection.createIndex({ status: 1, isActive: 1, category: 1, price: 1 }),
    bookingsCollection.createIndex({ customerId: 1, createdAt: -1 }),
    bookingsCollection.createIndex({ vendorId: 1, createdAt: -1 }),
    bookingsCollection.createIndex({ serviceId: 1, eventDate: 1, status: 1 }),
    transactionsCollection.createIndex({ vendorId: 1, createdAt: -1 }),
    transactionsCollection.createIndex(
      { stripeSessionId: 1 },
      { unique: true, sparse: true },
    ),
  ]);
}

export async function connectDB() {
  if (!globalCache.connectPromise) {
    globalCache.connectPromise = client
      .connect()
      .then(async () => {
        db = client.db(DB_NAME);
        await db.command({ ping: 1 });
        await ensureIndexes();
        return db;
      })
      .catch((err) => {
        globalCache.connectPromise = null;
        globalCache.indexesEnsured = false;
        throw err;
      });
  }
  return globalCache.connectPromise;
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
  globalCache.connectPromise = null;
  globalCache.indexesEnsured = false;
  await client.close();
}
