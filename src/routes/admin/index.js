import { Router } from "express";
import { ObjectId } from "mongodb";
import {
  bookingsCollection,
  servicesCollection,
  transactionsCollection,
  usersCollection,
} from "../../config/db.js";
import { checkAuthenticatedUser, verifyAdmin } from "../../middleware/auth.js";
import { ApiError } from "../../utils/ApiError.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import { isSubscriptionActive } from "../../utils/subscription.js";
import {
  SERVICE_STATUSES,
  USER_ROLES,
  escapeRegex,
  parseObjectId,
} from "../../utils/validators.js";
import { attachVendorInfo } from "../services/index.js";

const router = Router();

// All routes in this file require an authenticated Admin
router.use(checkAuthenticatedUser, verifyAdmin);

function formatAdminUser(u) {
  const isPremium = isSubscriptionActive(u);
  return {
    id: u._id.toString(),
    name: u.name || "",
    email: u.email || "",
    image: u.image || null,
    role: u.role || "customer",
    isBlocked: Boolean(u.isBlocked),
    businessName: u.businessName || "",
    subscriptionPlan: isPremium ? "premium" : "free",
    subscriptionExpiresAt: u.subscriptionExpiresAt || null,
    isPremium,
    createdAt: u.createdAt || null,
  };
}

// List all users with search, role, and active/blocked filter
router.get("/users", async (req, res) => {
  const { search = "", role = "", status = "" } = req.query;
  const filter = {};

  if (typeof search === "string" && search.trim()) {
    const regex = new RegExp(escapeRegex(search.trim()), "i");
    filter.$or = [{ name: regex }, { email: regex }, { businessName: regex }];
  }

  if (typeof role === "string" && USER_ROLES.includes(role.trim())) {
    filter.role = role.trim();
  }

  if (status === "blocked") {
    filter.isBlocked = true;
  } else if (status === "active") {
    filter.isBlocked = { $ne: true };
  }

  const users = await usersCollection
    .find(filter)
    .sort({ createdAt: -1 })
    .toArray();

  return sendSuccess(
    res,
    users.map(formatAdminUser),
    "Users retrieved successfully",
  );
});

// Get one user's details and counts
router.get("/users/:id", async (req, res) => {
  const userId = parseObjectId(req.params.id, "user ID");
  const user = await usersCollection.findOne({ _id: userId });

  if (!user) {
    throw new ApiError(404, "User not found");
  }

  const [servicesCount, vendorBookingsCount, customerBookingsCount, transactionsCount] =
    await Promise.all([
      servicesCollection.countDocuments({ vendorId: userId }),
      bookingsCollection.countDocuments({ vendorId: userId }),
      bookingsCollection.countDocuments({ customerId: userId }),
      transactionsCollection.countDocuments({ vendorId: userId }),
    ]);

  return sendSuccess(
    res,
    {
      ...formatAdminUser(user),
      stats: {
        servicesCount,
        vendorBookingsCount,
        customerBookingsCount,
        transactionsCount,
      },
    },
    "User details retrieved successfully",
  );
});

// Block or unblock a customer or vendor
router.patch("/users/:id/block", async (req, res) => {
  const userId = parseObjectId(req.params.id, "user ID");

  if (userId.toString() === req.user.id) {
    throw new ApiError(400, "You cannot block your own admin account");
  }

  const existing = await usersCollection.findOne({ _id: userId });
  if (!existing) {
    throw new ApiError(404, "User not found");
  }

  if (existing.role === "admin") {
    throw new ApiError(403, "Cannot block another admin account");
  }

  const nextBlocked =
    typeof req.body?.isBlocked === "boolean"
      ? req.body.isBlocked
      : !Boolean(existing.isBlocked);

  const updated = await usersCollection.findOneAndUpdate(
    { _id: userId },
    { $set: { isBlocked: nextBlocked, updatedAt: new Date() } },
    { returnDocument: "after" },
  );

  return sendSuccess(
    res,
    formatAdminUser(updated),
    `User ${nextBlocked ? "blocked" : "unblocked"} successfully`,
  );
});

// List all services for moderation
router.get("/services", async (req, res) => {
  const { search = "", category = "", status = "" } = req.query;
  const filter = {};

  if (typeof search === "string" && search.trim()) {
    const regex = new RegExp(escapeRegex(search.trim()), "i");
    filter.$or = [{ serviceName: regex }, { location: regex }, { category: regex }];
  }

  if (
    typeof category === "string" &&
    category.trim() &&
    category.trim().toLowerCase() !== "all"
  ) {
    filter.category = category.trim();
  }

  if (typeof status === "string" && SERVICE_STATUSES.includes(status.trim())) {
    filter.status = status.trim();
  }

  const rawServices = await servicesCollection
    .find(filter)
    .sort({ createdAt: -1 })
    .toArray();

  const services = await attachVendorInfo(rawServices);
  return sendSuccess(res, services, "Services retrieved successfully");
});

// Approve or reject a service
router.patch("/services/:id/status", async (req, res) => {
  const serviceId = parseObjectId(req.params.id, "service ID");
  const nextStatus =
    typeof req.body?.status === "string" ? req.body.status.trim() : "";

  if (!SERVICE_STATUSES.includes(nextStatus)) {
    throw new ApiError(
      400,
      `Status must be one of: ${SERVICE_STATUSES.join(", ")}`,
    );
  }

  const existing = await servicesCollection.findOne({ _id: serviceId });
  if (!existing) {
    throw new ApiError(404, "Service not found");
  }

  const updateFields = {
    status: nextStatus,
    updatedAt: new Date(),
  };

  if (nextStatus === "rejected") {
    updateFields.isActive = false;
  } else if (typeof req.body?.isActive === "boolean") {
    updateFields.isActive = req.body.isActive;
  } else if (nextStatus === "approved") {
    updateFields.isActive = true;
  }

  const updated = await servicesCollection.findOneAndUpdate(
    { _id: serviceId },
    { $set: updateFields },
    { returnDocument: "after" },
  );

  const [enriched] = await attachVendorInfo([updated]);
  return sendSuccess(res, enriched, `Service status updated to ${nextStatus}`);
});

// Delete any inappropriate service
router.delete("/services/:id", async (req, res) => {
  const serviceId = parseObjectId(req.params.id, "service ID");
  const existing = await servicesCollection.findOne({ _id: serviceId });

  if (!existing) {
    throw new ApiError(404, "Service not found");
  }

  await servicesCollection.deleteOne({ _id: serviceId });
  await bookingsCollection.updateMany(
    { serviceId, status: "pending" },
    { $set: { status: "cancelled", updatedAt: new Date() } },
  );

  return sendSuccess(
    res,
    { id: serviceId.toString() },
    "Service deleted by administrator",
  );
});

// Read-only platform subscription transactions
router.get("/transactions", async (req, res) => {
  const { status = "", search = "" } = req.query;
  const filter = {};

  if (typeof status === "string" && status.trim() && status.trim() !== "all") {
    filter.status = status.trim();
  }

  const rawTransactions = await transactionsCollection
    .find(filter)
    .sort({ createdAt: -1 })
    .toArray();

  const vendorIds = Array.from(
    new Set(
      rawTransactions
        .map((t) => t.vendorId?.toString())
        .filter((id) => id && ObjectId.isValid(id)),
    ),
  ).map((id) => new ObjectId(id));

  const vendors = await usersCollection
    .find(
      { _id: { $in: vendorIds } },
      { projection: { name: 1, businessName: 1, email: 1, image: 1 } },
    )
    .toArray();
  const vendorMap = new Map(vendors.map((v) => [v._id.toString(), v]));

  let list = rawTransactions.map((t) => {
    const v = vendorMap.get(t.vendorId?.toString());
    return {
      _id: t._id.toString(),
      vendorId: t.vendorId?.toString() || "",
      plan: t.plan,
      amount: t.amount,
      currency: t.currency,
      stripeSessionId: t.stripeSessionId,
      stripeSubscriptionId: t.stripeSubscriptionId || null,
      status: t.status,
      createdAt: t.createdAt,
      vendor: v
        ? {
            id: v._id.toString(),
            name: v.name || "",
            businessName: v.businessName || v.name || "",
            email: v.email || "",
            image: v.image || null,
          }
        : null,
    };
  });

  if (typeof search === "string" && search.trim()) {
    const q = search.trim().toLowerCase();
    list = list.filter(
      (t) =>
        t.vendor?.name?.toLowerCase().includes(q) ||
        t.vendor?.businessName?.toLowerCase().includes(q) ||
        t.vendor?.email?.toLowerCase().includes(q) ||
        t.stripeSessionId?.toLowerCase().includes(q),
    );
  }

  return sendSuccess(res, list, "Transactions retrieved successfully");
});

export default router;
