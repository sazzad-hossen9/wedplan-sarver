import { createLocalJWKSet, createRemoteJWKSet, jwtVerify } from "jose";
import { ObjectId } from "mongodb";
import { env } from "../config/env.js";
import { jwksCollection, usersCollection } from "../config/db.js";
import { ApiError } from "../utils/ApiError.js";
import { resolveEffectiveSubscription } from "../utils/subscription.js";

const remoteJWKS = createRemoteJWKSet(
  new URL(`${env.BETTER_AUTH_URL}/api/auth/jwks`),
);

const validIssuersAndAudiences = Array.from(
  new Set([env.BETTER_AUTH_URL, ...env.ALLOWED_ORIGINS]),
);

async function verifyWithLocalDbJwks(token) {
  const docs = await jwksCollection.find({}).toArray();
  const keys = docs
    .map((doc) => {
      try {
        const parsed =
          typeof doc.publicKey === "string"
            ? JSON.parse(doc.publicKey)
            : doc.publicKey;
        if (!parsed) return null;
        return {
          ...parsed,
          kid: parsed.kid || doc.id || doc._id?.toString(),
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  if (keys.length === 0) {
    throw new Error("No local JWKS keys available");
  }

  const localJWKS = createLocalJWKSet({ keys });
  return jwtVerify(token, localJWKS, {
    issuer: validIssuersAndAudiences,
    audience: validIssuersAndAudiences,
  });
}

async function verifyJwtToken(token) {
  try {
    return await jwtVerify(token, remoteJWKS, {
      issuer: validIssuersAndAudiences,
      audience: validIssuersAndAudiences,
    });
  } catch (err) {
    // Only fall back to MongoDB jwks collection on network/fetch failures,
    // never on expired tokens or invalid signatures.
    const code = err?.code || "";
    const isJwtRejection =
      code.startsWith("ERR_JWT_") ||
      code === "ERR_JWS_INVALID" ||
      code === "ERR_JWS_SIGNATURE_VERIFICATION_FAILED";
    if (isJwtRejection) {
      throw err;
    }
    return verifyWithLocalDbJwks(token);
  }
}

async function findLiveUser(payload) {
  const rawId = payload.id || payload.sub;
  let user = null;

  if (rawId && ObjectId.isValid(rawId)) {
    user = await usersCollection.findOne({ _id: new ObjectId(rawId) });
  }
  if (!user && rawId) {
    user = await usersCollection.findOne({ id: rawId });
  }
  if (!user && payload.email) {
    user = await usersCollection.findOne({ email: payload.email });
  }
  return user;
}

function serializeAuthUser(user, effectiveSub) {
  return {
    _id: user._id,
    id: user._id.toString(),
    name: user.name || "",
    email: user.email || "",
    image: user.image || null,
    role: user.role || "customer",
    isBlocked: Boolean(user.isBlocked),
    businessName: user.businessName || "",
    subscriptionPlan: effectiveSub.subscriptionPlan,
    subscriptionExpiresAt: effectiveSub.subscriptionExpiresAt,
    stripeCustomerId: user.stripeCustomerId || null,
    stripeSubscriptionId: user.stripeSubscriptionId || null,
  };
}

export const checkAuthenticatedUser = async (req, _res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new ApiError(401, "Unauthorized: Missing or malformed Bearer token");
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    throw new ApiError(401, "Unauthorized: Empty authentication token");
  }

  let payload;
  try {
    const verified = await verifyJwtToken(token);
    payload = verified.payload;
  } catch (err) {
    const message =
      err?.code === "ERR_JWT_EXPIRED"
        ? "Unauthorized: Token has expired"
        : "Unauthorized: Invalid authentication token";
    throw new ApiError(401, message);
  }

  const user = await findLiveUser(payload);
  if (!user) {
    throw new ApiError(401, "Unauthorized: User account not found");
  }

  if (user.isBlocked) {
    throw new ApiError(
      403,
      "Forbidden: Your account has been blocked. Please contact support.",
    );
  }

  const effectiveSub = await resolveEffectiveSubscription(user);
  req.user = serializeAuthUser(user, effectiveSub);
  next();
};

export const optionalAuth = async (req, _res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return next();
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return next();
  }

  try {
    const { payload } = await verifyJwtToken(token);
    const user = await findLiveUser(payload);
    if (user && !user.isBlocked) {
      const effectiveSub = await resolveEffectiveSubscription(user);
      req.user = serializeAuthUser(user, effectiveSub);
    }
  } catch {
    // Ignore invalid optional tokens; treat as unauthenticated
  }
  next();
};

export const verifyRole = (allowedRoles) => {
  return (req, _res, next) => {
    if (!req.user) {
      throw new ApiError(401, "Unauthorized: Authentication required");
    }
    if (!allowedRoles.includes(req.user.role)) {
      throw new ApiError(
        403,
        "Forbidden: You do not have permission to access this resource",
      );
    }
    next();
  };
};

export const verifyAdmin = verifyRole(["admin"]);
export const verifyVendor = verifyRole(["vendor"]);
export const verifyCustomer = verifyRole(["customer"]);
