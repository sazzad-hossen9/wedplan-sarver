import { Router } from "express";
import { ObjectId } from "mongodb";
import {
  bookingsCollection,
  servicesCollection,
  usersCollection,
} from "../../config/db.js";
import {
  checkAuthenticatedUser,
  optionalAuth,
  verifyVendor,
} from "../../middleware/auth.js";
import { ApiError } from "../../utils/ApiError.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import {
  FREE_ACTIVE_SERVICE_LIMIT,
  isSubscriptionActive,
} from "../../utils/subscription.js";
import {
  SERVICE_CATEGORIES,
  escapeRegex,
  parseObjectId,
  validateServiceInput,
} from "../../utils/validators.js";

const router = Router();

// Attach vendor details (name, businessName, premium badge) to each service
export async function attachVendorInfo(services) {
  if (!services || services.length === 0) return [];

  const vendorIds = Array.from(
    new Set(
      services
        .map((s) => s.vendorId?.toString())
        .filter((id) => id && ObjectId.isValid(id)),
    ),
  ).map((id) => new ObjectId(id));

  const vendors = await usersCollection
    .find(
      { _id: { $in: vendorIds } },
      {
        projection: {
          name: 1,
          email: 1,
          image: 1,
          businessName: 1,
          subscriptionPlan: 1,
          subscriptionExpiresAt: 1,
          isBlocked: 1,
        },
      },
    )
    .toArray();

  const vendorMap = new Map(vendors.map((v) => [v._id.toString(), v]));

  return services.map((service) => {
    const v = vendorMap.get(service.vendorId?.toString());
    const isPremium = v ? isSubscriptionActive(v) : false;

    return {
      ...service,
      _id: service._id.toString(),
      vendorId: service.vendorId?.toString() || "",
      vendor: v
        ? {
            id: v._id.toString(),
            name: v.name || "",
            businessName: v.businessName || v.name || "",
            email: v.email || "",
            image: v.image || null,
            isPremium,
            subscriptionPlan: isPremium ? "premium" : "free",
          }
        : null,
    };
  });
}

async function getBlockedVendorIds() {
  const blocked = await usersCollection
    .find({ role: "vendor", isBlocked: true }, { projection: { _id: 1 } })
    .toArray();
  return blocked.map((u) => u._id);
}

// Public: list categories with live counts of approved & active services
router.get("/categories", async (_req, res) => {
  const blockedVendorIds = await getBlockedVendorIds();
  const match = { status: "approved", isActive: true };
  if (blockedVendorIds.length > 0) {
    match.vendorId = { $nin: blockedVendorIds };
  }

  const grouped = await servicesCollection
    .aggregate([
      { $match: match },
      { $group: { _id: "$category", count: { $sum: 1 } } },
    ])
    .toArray();

  const countMap = new Map(grouped.map((item) => [item._id, item.count]));
  const categories = SERVICE_CATEGORIES.map((name) => ({
    name,
    count: countMap.get(name) || 0,
  }));

  return sendSuccess(res, categories, "Service categories retrieved successfully");
});

// Public: browse approved & active services with search, filters, and price sorting
router.get("/", async (req, res) => {
  const {
    search = "",
    category = "",
    location = "",
    minPrice,
    maxPrice,
    sort = "newest",
    page = "1",
    limit = "12",
  } = req.query;

  // Step 1: Build query filter (only approved & active services from unblocked vendors)
  const blockedVendorIds = await getBlockedVendorIds();
  const filter = { status: "approved", isActive: true };

  if (blockedVendorIds.length > 0) {
    filter.vendorId = { $nin: blockedVendorIds };
  }

  if (typeof search === "string" && search.trim()) {
    const regex = new RegExp(escapeRegex(search.trim()), "i");
    filter.$or = [
      { serviceName: regex },
      { description: regex },
      { category: regex },
      { location: regex },
    ];
  }

  if (
    typeof category === "string" &&
    category.trim() &&
    category.trim().toLowerCase() !== "all"
  ) {
    filter.category = category.trim();
  }

  if (typeof location === "string" && location.trim()) {
    filter.location = new RegExp(escapeRegex(location.trim()), "i");
  }

  const min = minPrice !== undefined && minPrice !== "" ? Number(minPrice) : null;
  const max = maxPrice !== undefined && maxPrice !== "" ? Number(maxPrice) : null;
  if (
    (min !== null && Number.isFinite(min)) ||
    (max !== null && Number.isFinite(max))
  ) {
    filter.price = {};
    if (min !== null && Number.isFinite(min)) filter.price.$gte = min;
    if (max !== null && Number.isFinite(max)) filter.price.$lte = max;
  }

  // Step 2: Apply sorting and pagination
  let sortOption = { createdAt: -1 };
  if (sort === "price_asc") {
    sortOption = { price: 1, createdAt: -1 };
  } else if (sort === "price_desc") {
    sortOption = { price: -1, createdAt: -1 };
  }

  const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
  const limitNum = Math.min(50, Math.max(1, parseInt(String(limit), 10) || 12));
  const skip = (pageNum - 1) * limitNum;

  const [total, rawServices] = await Promise.all([
    servicesCollection.countDocuments(filter),
    servicesCollection
      .find(filter)
      .sort(sortOption)
      .skip(skip)
      .limit(limitNum)
      .toArray(),
  ]);

  const services = await attachVendorInfo(rawServices);

  return sendSuccess(res, services, "Services retrieved successfully", 200, {
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.max(1, Math.ceil(total / limitNum)),
  });
});

// Vendor: list own services (pending, approved, and rejected)
router.get("/mine", checkAuthenticatedUser, verifyVendor, async (req, res) => {
  const { status = "", search = "" } = req.query;
  const filter = { vendorId: req.user._id };

  if (
    typeof status === "string" &&
    ["pending", "approved", "rejected"].includes(status.trim())
  ) {
    filter.status = status.trim();
  }

  if (typeof search === "string" && search.trim()) {
    const regex = new RegExp(escapeRegex(search.trim()), "i");
    filter.$or = [
      { serviceName: regex },
      { category: regex },
      { location: regex },
    ];
  }

  const [rawServices, activeCount] = await Promise.all([
    servicesCollection.find(filter).sort({ createdAt: -1 }).toArray(),
    servicesCollection.countDocuments({
      vendorId: req.user._id,
      isActive: true,
      status: { $ne: "rejected" },
    }),
  ]);

  const services = await attachVendorInfo(rawServices);
  const isPremium = isSubscriptionActive(req.user);

  return sendSuccess(res, services, "Vendor services retrieved successfully", 200, {
    total: services.length,
    activeCount,
    maxActive: isPremium ? null : FREE_ACTIVE_SERVICE_LIMIT,
    isPremium,
  });
});

// Public / Owner / Admin: get one service by ID
router.get("/:id", optionalAuth, async (req, res) => {
  const serviceId = parseObjectId(req.params.id, "service ID");
  const service = await servicesCollection.findOne({ _id: serviceId });

  if (!service) {
    throw new ApiError(404, "Service not found");
  }

  const isOwner = req.user && service.vendorId?.toString() === req.user.id;
  const isAdmin = req.user && req.user.role === "admin";
  const isPublic = service.status === "approved" && service.isActive === true;

  if (!isPublic && !isOwner && !isAdmin) {
    throw new ApiError(404, "Service is not currently available");
  }

  const [enriched] = await attachVendorInfo([service]);
  return sendSuccess(res, enriched, "Service retrieved successfully");
});

// Vendor: create a new service (starts in "pending" status for admin review)
router.post("/", checkAuthenticatedUser, verifyVendor, async (req, res) => {
  // Step 1: Validate input fields
  const clean = validateServiceInput(req.body, { partial: false });

  // Step 2: Check Free plan active service limit (max 3 active services)
  const isPremium = isSubscriptionActive(req.user);
  if (!isPremium) {
    const activeCount = await servicesCollection.countDocuments({
      vendorId: req.user._id,
      isActive: true,
      status: { $ne: "rejected" },
    });
    if (activeCount >= FREE_ACTIVE_SERVICE_LIMIT) {
      throw new ApiError(
        403,
        `Free plan allows a maximum of ${FREE_ACTIVE_SERVICE_LIMIT} active services. Upgrade to Premium to publish unlimited services.`,
      );
    }
  }

  // Step 3: Insert the new service
  const now = new Date();
  const newService = {
    vendorId: req.user._id,
    serviceName: clean.serviceName,
    category: clean.category,
    description: clean.description,
    price: clean.price,
    location: clean.location,
    images: clean.images,
    status: "pending",
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };

  const result = await servicesCollection.insertOne(newService);
  const [enriched] = await attachVendorInfo([
    { ...newService, _id: result.insertedId },
  ]);

  return sendSuccess(res, enriched, "Service submitted for admin approval", 201);
});

// Vendor: update own service
router.patch("/:id", checkAuthenticatedUser, verifyVendor, async (req, res) => {
  const serviceId = parseObjectId(req.params.id, "service ID");
  const existing = await servicesCollection.findOne({ _id: serviceId });

  if (!existing) {
    throw new ApiError(404, "Service not found");
  }

  if (existing.vendorId.toString() !== req.user.id) {
    throw new ApiError(403, "Forbidden: You can only update your own services");
  }

  if (req.body?.status !== undefined) {
    throw new ApiError(
      403,
      "Forbidden: Vendors cannot directly modify service approval status",
    );
  }

  const clean = validateServiceInput(req.body, { partial: true });
  if (Object.keys(clean).length === 0) {
    throw new ApiError(400, "No valid fields provided to update");
  }

  if (clean.isActive === true && existing.status === "rejected") {
    throw new ApiError(400, "Rejected services cannot be activated");
  }

  if (
    clean.isActive === true &&
    !existing.isActive &&
    !isSubscriptionActive(req.user)
  ) {
    const activeCount = await servicesCollection.countDocuments({
      vendorId: req.user._id,
      isActive: true,
      status: { $ne: "rejected" },
    });
    if (activeCount >= FREE_ACTIVE_SERVICE_LIMIT) {
      throw new ApiError(
        403,
        `Free plan allows a maximum of ${FREE_ACTIVE_SERVICE_LIMIT} active services. Upgrade to Premium for unlimited services.`,
      );
    }
  }

  const updated = await servicesCollection.findOneAndUpdate(
    { _id: serviceId, vendorId: req.user._id },
    { $set: { ...clean, updatedAt: new Date() } },
    { returnDocument: "after" },
  );

  const [enriched] = await attachVendorInfo([updated]);
  return sendSuccess(res, enriched, "Service updated successfully");
});

// Vendor: toggle active / paused availability for own service
router.patch(
  "/:id/availability",
  checkAuthenticatedUser,
  verifyVendor,
  async (req, res) => {
    const serviceId = parseObjectId(req.params.id, "service ID");
    const existing = await servicesCollection.findOne({ _id: serviceId });

    if (!existing) {
      throw new ApiError(404, "Service not found");
    }

    if (existing.vendorId.toString() !== req.user.id) {
      throw new ApiError(
        403,
        "Forbidden: You can only manage availability of your own services",
      );
    }

    const nextActive =
      typeof req.body?.isActive === "boolean"
        ? req.body.isActive
        : !existing.isActive;

    if (nextActive && existing.status === "rejected") {
      throw new ApiError(400, "Rejected services cannot be activated");
    }

    if (nextActive && !existing.isActive && !isSubscriptionActive(req.user)) {
      const activeCount = await servicesCollection.countDocuments({
        vendorId: req.user._id,
        isActive: true,
        status: { $ne: "rejected" },
      });
      if (activeCount >= FREE_ACTIVE_SERVICE_LIMIT) {
        throw new ApiError(
          403,
          `Free plan allows a maximum of ${FREE_ACTIVE_SERVICE_LIMIT} active services. Upgrade to Premium for unlimited services.`,
        );
      }
    }

    const updated = await servicesCollection.findOneAndUpdate(
      { _id: serviceId, vendorId: req.user._id },
      { $set: { isActive: nextActive, updatedAt: new Date() } },
      { returnDocument: "after" },
    );

    const [enriched] = await attachVendorInfo([updated]);
    return sendSuccess(
      res,
      enriched,
      `Service ${nextActive ? "activated" : "paused"} successfully`,
    );
  },
);

// Vendor: delete own service and cancel its pending bookings
router.delete("/:id", checkAuthenticatedUser, verifyVendor, async (req, res) => {
  const serviceId = parseObjectId(req.params.id, "service ID");
  const existing = await servicesCollection.findOne({ _id: serviceId });

  if (!existing) {
    throw new ApiError(404, "Service not found");
  }

  if (existing.vendorId.toString() !== req.user.id) {
    throw new ApiError(403, "Forbidden: You can only delete your own services");
  }

  await servicesCollection.deleteOne({ _id: serviceId, vendorId: req.user._id });
  await bookingsCollection.updateMany(
    { serviceId, status: "pending" },
    { $set: { status: "cancelled", updatedAt: new Date() } },
  );

  return sendSuccess(
    res,
    { id: serviceId.toString() },
    "Service deleted successfully",
  );
});

export default router;
