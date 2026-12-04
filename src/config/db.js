import { MongoClient } from "mongodb";
import { env } from "./env.js";

// Same database name the frontend (Better Auth) uses.
export const DB_NAME = env.DB_NAME;

// Reuse one MongoClient across serverless invocations (Vercel).
const mongoCache = globalThis.__wedplanMongoCache || {
  client: new MongoClient(env.DB_URI, { maxPoolSize: 10 }),
  connectPromise: null,
  indexesReady: false,
};
globalThis.__wedplanMongoCache = mongoCache;

const client = mongoCache.client;
let db = client.db(DB_NAME);

async function ensureIndexes() {
  if (mongoCache.indexesReady) return;
  mongoCache.indexesReady = true;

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
    testimonialsCollection.createIndex({ createdAt: -1 }),
  ]);
}

// Opens the connection and checks it with a ping.
export async function connectDB() {
  if (!mongoCache.connectPromise) {
    mongoCache.connectPromise = client
      .connect()
      .then(async () => {
        db = client.db(DB_NAME);
        await db.command({ ping: 1 });
        await ensureIndexes();
        return db;
      })
      .catch((err) => {
        mongoCache.connectPromise = null;
        mongoCache.indexesReady = false;
        throw err;
      });
  }

  return mongoCache.connectPromise;
}

export function getDB() {
  return db;
}

// Better Auth saves users in the "user" collection.
export const usersCollection = db.collection("user");
export const jwksCollection = db.collection("jwks");
export const servicesCollection = db.collection("services");
export const bookingsCollection = db.collection("bookings");
export const transactionsCollection = db.collection("transactions");
export const testimonialsCollection = db.collection("testimonials");

export async function closeDB() {
  mongoCache.connectPromise = null;
  mongoCache.indexesReady = false;
  await client.close();
}
