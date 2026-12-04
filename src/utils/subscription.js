import { usersCollection } from "../config/db.js";

export const FREE_ACTIVE_SERVICE_LIMIT = 3;
export const PREMIUM_PRICE_CENTS = 999; // $9.99 / month
export const PREMIUM_PRICE_DOLLARS = 9.99;

export function isSubscriptionActive(user) {
  if (!user || user.subscriptionPlan !== "premium") {
    return false;
  }
  if (!user.subscriptionExpiresAt) {
    return true;
  }
  return new Date(user.subscriptionExpiresAt).getTime() > Date.now();
}

export async function resolveEffectiveSubscription(user) {
  if (!user) return { subscriptionPlan: "free", subscriptionExpiresAt: null };

  if (
    user.subscriptionPlan === "premium" &&
    user.subscriptionExpiresAt &&
    new Date(user.subscriptionExpiresAt).getTime() <= Date.now()
  ) {
    await usersCollection.updateOne(
      { _id: user._id },
      {
        $set: {
          subscriptionPlan: "free",
          updatedAt: new Date(),
        },
      },
    );
    return {
      subscriptionPlan: "free",
      subscriptionExpiresAt: user.subscriptionExpiresAt,
    };
  }

  return {
    subscriptionPlan: user.subscriptionPlan === "premium" ? "premium" : "free",
    subscriptionExpiresAt: user.subscriptionExpiresAt || null,
  };
}

