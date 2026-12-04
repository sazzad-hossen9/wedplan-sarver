import { createLocalJWKSet, createRemoteJWKSet, jwtVerify } from "jose";
import { ObjectId } from "mongodb";
import { env } from "../config/env.js";
import { jwksCollection, usersCollection } from "../config/db.js";
import { ApiError } from "../utils/ApiError.js";
import { resolveEffectiveSubscription } from "../utils/subscription.js";

const remoteJWKS = createRemoteJWKSet(
  new URL(`${env.BETTER_AUTH_URL}/api/auth/jwks`),
);

const validIssuers = Array.from(
  new Set([env.BETTER_AUTH_URL, ...env.ALLOWED_ORIGINS]),
);

// Fallback to MongoDB jwks keys only if the remote JWKS endpoint cannot be reached
async function verifyUsingDbJwks(token) {
  const docs = await jwksCollection.find({}).toArray();
  const keys = docs
    .map((doc) => {
      try {
        const key =
          typeof doc.publicKey === "string"
            ? JSON.parse(doc.publicKey)
            : doc.publicKey;
        if (!key) return null;
        return { ...key, kid: key.kid || doc.id || doc._id?.toString() };
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  if (keys.length === 0) {
    throw new Error("No local JWKS keys found");
  }

  return jwtVerify(token, createLocalJWKSet({ keys }), {
    issuer: validIssuers,
    audience: validIssuers,
  });
}

async function verifyToken(token) {
  try {
    return await jwtVerify(token, remoteJWKS, {
      issuer: validIssuers,
      audience: validIssuers,
    });
  } catch (err) {
    const code = err?.code || "";
    const isRejectedToken =
      code.startsWith("ERR_JWT_") ||
      code === "ERR_JWS_INVALID" ||
      code === "ERR_JWS_SIGNATURE_VERIFICATION_FAILED";

    if (isRejectedToken) {
      throw err;
    }

    return verifyUsingDbJwks(token);
  }
}

async function findUserFromPayload(payload) {
  const userId = payload.id || payload.sub;
  let user = null;

  if (userId && ObjectId.isValid(userId)) {
    user = await usersCollection.findOne({ _id: new ObjectId(userId) });
  }
  if (!user && userId) {
    user = await usersCollection.findOne({ id: userId });
  }
  if (!user && payload.email) {
    user = await usersCollection.findOne({ email: payload.email });
  }

  return user;
}

function buildReqUser(user, subInfo) {
  return {
    _id: user._id,
    id: user._id.toString(),
    name: user.name || "",
    email: user.email || "",
    image: user.image || null,
    role: user.role || "customer",
    isBlocked: Boolean(user.isBlocked),
    businessName: user.businessName || "",
    subscriptionPlan: subInfo.subscriptionPlan,
    subscriptionExpiresAt: subInfo.subscriptionExpiresAt,
    stripeCustomerId: user.stripeCustomerId || null,
    stripeSubscriptionId: user.stripeSubscriptionId || null,
  };
}

export const checkAuthenticatedUser = async (req, _res, next) => {
  // Step 1: Read Bearer token from Authorization header
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new ApiError(401, "Unauthorized: No token provided");
  }

  const token = authHeader.split(" ")[1]?.trim();
  if (!token) {
    throw new ApiError(401, "Unauthorized: Empty token");
  }

  // Step 2: Verify the JWT signature with Better Auth JWKS
  let payload;
  try {
    const result = await verifyToken(token);
    payload = result.payload;
  } catch (err) {
    const msg =
      err?.code === "ERR_JWT_EXPIRED"
        ? "Unauthorized: Token has expired"
        : "Unauthorized: Invalid token";
    throw new ApiError(401, msg);
  }

  // Step 3: Load the live user from MongoDB so block status & plan changes apply immediately
  const user = await findUserFromPayload(payload);
  if (!user) {
    throw new ApiError(401, "Unauthorized: User account not found");
  }

  if (user.isBlocked) {
    throw new ApiError(
      403,
      "Forbidden: Your account has been blocked. Please contact support.",
    );
  }

  const subInfo = await resolveEffectiveSubscription(user);
  req.user = buildReqUser(user, subInfo);
  next();
};

export const optionalAuth = async (req, _res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return next();
  }

  const token = authHeader.split(" ")[1]?.trim();
  if (!token) return next();

  try {
    const { payload } = await verifyToken(token);
    const user = await findUserFromPayload(payload);
    if (user && !user.isBlocked) {
      const subInfo = await resolveEffectiveSubscription(user);
      req.user = buildReqUser(user, subInfo);
    }
  } catch {
    // Public route: ignore invalid optional token
  }

  next();
};

export const verifyRole = (roles) => {
  return (req, _res, next) => {
    const role = req.user?.role;

    if (!role) {
      throw new ApiError(401, "Unauthorized: Authentication required");
    }

    if (!roles.includes(role)) {
      throw new ApiError(
        403,
        "Forbidden: You do not have the required role to access this resource",
      );
    }

    next();
  };
};

export const verifyAdmin = verifyRole(["admin"]);
export const verifyVendor = verifyRole(["vendor"]);
export const verifyCustomer = verifyRole(["customer"]);
