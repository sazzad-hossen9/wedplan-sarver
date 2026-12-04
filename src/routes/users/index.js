import { Router } from "express";
import { usersCollection } from "../../config/db.js";
import { checkAuthenticatedUser } from "../../middleware/auth.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import { isSubscriptionActive } from "../../utils/subscription.js";
import { validateProfileInput } from "../../utils/validators.js";

const router = Router();

function formatUserProfile(user) {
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

// Get logged-in user's live profile
router.get("/me", checkAuthenticatedUser, async (req, res) => {
  const user = await usersCollection.findOne({ _id: req.user._id });
  return sendSuccess(
    res,
    formatUserProfile(user || req.user),
    "Profile retrieved successfully",
  );
});

// Update logged-in user's profile (name, photo, and businessName for vendors)
router.patch("/me", checkAuthenticatedUser, async (req, res) => {
  const updateData = validateProfileInput(req.body, req.user.role);

  const updatedUser = await usersCollection.findOneAndUpdate(
    { _id: req.user._id },
    { $set: { ...updateData, updatedAt: new Date() } },
    { returnDocument: "after" },
  );

  return sendSuccess(
    res,
    formatUserProfile(updatedUser),
    "Profile updated successfully",
  );
});

export default router;
