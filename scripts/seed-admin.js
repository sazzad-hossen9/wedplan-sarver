import { randomBytes, scrypt } from "node:crypto";
import { env } from "../src/config/env.js";
import { closeDB, connectDB, getDB } from "../src/config/db.js";

const SCRYPT_CONFIG = {
  N: 16384,
  r: 16,
  p: 1,
  dkLen: 64,
};

function hashBetterAuthPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize("NFKC"),
      salt,
      SCRYPT_CONFIG.dkLen,
      {
        N: SCRYPT_CONFIG.N,
        r: SCRYPT_CONFIG.r,
        p: SCRYPT_CONFIG.p,
        maxmem: 128 * SCRYPT_CONFIG.N * SCRYPT_CONFIG.r * 2,
      },
      (err, key) => {
        if (err) return reject(err);
        resolve(`${salt}:${key.toString("hex")}`);
      },
    );
  });
}

async function seedAdmin() {
  const email = (env.ADMIN_EMAIL || "").trim().toLowerCase();
  const password = env.ADMIN_PASSWORD || "";
  const name = (process.env.ADMIN_NAME || "WedPlan Admin").trim();

  if (!email || !password) {
    console.error(
      "Missing ADMIN_EMAIL or ADMIN_PASSWORD in environment variables. Admin seed aborted.",
    );
    process.exit(1);
  }

  if (password.length < 6) {
    console.error("ADMIN_PASSWORD must be at least 6 characters.");
    process.exit(1);
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password)) {
    console.warn(
      "Note: ADMIN_PASSWORD does not contain both uppercase and lowercase letters (Sign Up requires both).",
    );
  }

  await connectDB();
  const db = getDB();
  const users = db.collection("user");
  const accounts = db.collection("account");

  const now = new Date();
  const passwordHash = await hashBetterAuthPassword(password);

  let adminUser = await users.findOne({ email });

  if (adminUser) {
    await users.updateOne(
      { _id: adminUser._id },
      {
        $set: {
          name,
          role: "admin",
          isBlocked: false,
          subscriptionPlan: "free",
          subscriptionExpiresAt: null,
          updatedAt: now,
        },
      },
    );
    console.log(`Updated existing admin account for ${email}`);
  } else {
    const insertResult = await users.insertOne({
      name,
      email,
      emailVerified: true,
      image: null,
      role: "admin",
      isBlocked: false,
      businessName: "",
      subscriptionPlan: "free",
      subscriptionExpiresAt: null,
      createdAt: now,
      updatedAt: now,
    });
    adminUser = { _id: insertResult.insertedId, email };
    console.log(`Created new admin account for ${email}`);
  }

  const existingCredential = await accounts.findOne({
    userId: adminUser._id,
    providerId: "credential",
  });

  if (existingCredential) {
    await accounts.updateOne(
      { _id: existingCredential._id },
      {
        $set: {
          password: passwordHash,
          updatedAt: now,
        },
      },
    );
  } else {
    await accounts.insertOne({
      userId: adminUser._id,
      accountId: adminUser._id.toString(),
      providerId: "credential",
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });
  }

  console.log("Admin credentials synced securely with Better Auth collections.");
}

seedAdmin()
  .catch((err) => {
    console.error("Admin seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDB();
  });

