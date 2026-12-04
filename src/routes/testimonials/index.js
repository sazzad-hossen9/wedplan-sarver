import { Router } from "express";
import { testimonialsCollection } from "../../config/db.js";
import { checkAuthenticatedUser } from "../../middleware/auth.js";
import { ApiError } from "../../utils/ApiError.js";
import { sendSuccess } from "../../utils/apiResponse.js";

const router = Router();

function formatTestimonial(doc) {
  return {
    _id: doc._id.toString(),
    userId: doc.userId?.toString() || null,
    name: doc.name || "WedPlan Member",
    roleLabel: doc.roleLabel || "Verified Couple",
    image: doc.image || null,
    rating: Number(doc.rating) || 5,
    quote: doc.quote || "",
    createdAt: doc.createdAt || null,
  };
}

// Public: list all customer & vendor testimonials (newest first)
router.get("/", async (_req, res) => {
  const docs = await testimonialsCollection
    .find({})
    .sort({ createdAt: -1 })
    .limit(30)
    .toArray();

  return sendSuccess(
    res,
    docs.map(formatTestimonial),
    "Testimonials retrieved successfully",
  );
});

// Logged-in user: submit a rating (1-5) and review for the Home page
router.post("/", checkAuthenticatedUser, async (req, res) => {
  // Step 1: Validate rating and review text
  const rating = Number(req.body?.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new ApiError(400, "Please select a rating between 1 and 5 stars");
  }

  const quote =
    typeof req.body?.quote === "string" ? req.body.quote.trim() : "";
  if (quote.length < 10 || quote.length > 500) {
    throw new ApiError(400, "Review must be between 10 and 500 characters");
  }

  const defaultLabel =
    req.user.role === "vendor"
      ? req.user.businessName || "Wedding Vendor"
      : "Verified Couple";

  const customLabel =
    typeof req.body?.roleLabel === "string" ? req.body.roleLabel.trim() : "";
  const roleLabel = customLabel ? customLabel.slice(0, 60) : defaultLabel;

  // Step 2: Save testimonial into MongoDB
  const newDoc = {
    userId: req.user._id,
    name: req.user.name || "WedPlan Member",
    roleLabel,
    image: req.user.image || null,
    rating,
    quote,
    createdAt: new Date(),
  };

  const result = await testimonialsCollection.insertOne(newDoc);

  return sendSuccess(
    res,
    formatTestimonial({ ...newDoc, _id: result.insertedId }),
    "Thank you for sharing your review!",
    201,
  );
});

export default router;

