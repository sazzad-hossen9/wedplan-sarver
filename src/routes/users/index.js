import { Router } from "express";
import { usersCollection } from "../../config/db.js";
import { checkAuthenticatedUser } from "../../middleware/auth.js";
import { sendResponse } from "../../utils/apiResponse.js";
import { isSubscriptionActive } from "../../utils/subscription.js";
import { validateProfileInput } from "../../utils/validators.js";

const router = Router();

function serializeProfile(user) {
  const isPremium = isSubscriptionActive(user);
  return {
    id: user._id.toString(),
    name: user.name || "",
    email: user.email || "",
    image: user.image || null,
    role: user.role || "customer",
    isBlocked: Boolean(user.isBlocked),
    businessName: user.businessName || "",
    subscriptionPlan: isPremium ? "premium" : "free",
    subscriptionExpiresAt: user.subscriptionExpiresAt || null,
    isPremium,
    createdAt: user.createdAt || null,
  };
}

// Get authenticated user's live profile
router.get("/me", checkAuthenticatedUser, async (req, res) => {
  const user = await usersCollection.findOne({ _id: req.user._id });
  return sendResponse(res, {
    message: "Profile retrieved successfully",
    data: serializeProfile(user || req.user),
  });
});

// Update authenticated user's editable profile fields (cannot change role/subscription/isBlocked)
router.patch("/me", checkAuthenticatedUser, async (req, res) => {
  const updateFields = validateProfileInput(req.body, req.user.role);

  const updated = await usersCollection.findOneAndUpdate(
    { _id: req.user._id },
    { $set: { ...updateFields, updatedAt: new Date() } },
    { returnDocument: "after" },
  );

  return sendResponse(res, {
    message: "Profile updated successfully",
    data: serializeProfile(updated),
  });
});

export default router;
