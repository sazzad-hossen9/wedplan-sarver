import { Router } from "express";
import { ObjectId } from "mongodb";
import {
  bookingsCollection,
  servicesCollection,
  transactionsCollection,
  usersCollection,
} from "../../config/db.js";
import {
  checkAuthenticatedUser,
  verifyAdmin,
  verifyCustomer,
  verifyVendor,
} from "../../middleware/auth.js";
import { sendResponse } from "../../utils/apiResponse.js";
import {
  FREE_ACTIVE_SERVICE_LIMIT,
  isSubscriptionActive,
} from "../../utils/subscription.js";

const router = Router();

// Vendor Dashboard Overview Stats
router.get(
  "/vendor",
  checkAuthenticatedUser,
  verifyVendor,
  async (req, res) => {
    const vendorId = req.user._id;

    const [
      totalServices,
      activeServices,
      activeSlotCount,
      pendingServices,
      pendingBookings,
      acceptedBookings,
      rejectedBookings,
      totalBookings,
      recentBookingsRaw,
    ] = await Promise.all([
      servicesCollection.countDocuments({ vendorId }),
      servicesCollection.countDocuments({
        vendorId,
        isActive: true,
        status: "approved",
      }),
      servicesCollection.countDocuments({
        vendorId,
        isActive: true,
        status: { $ne: "rejected" },
      }),
      servicesCollection.countDocuments({ vendorId, status: "pending" }),
      bookingsCollection.countDocuments({ vendorId, status: "pending" }),
      bookingsCollection.countDocuments({ vendorId, status: "accepted" }),
      bookingsCollection.countDocuments({ vendorId, status: "rejected" }),
      bookingsCollection.countDocuments({ vendorId }),
      bookingsCollection
        .find({ vendorId })
        .sort({ createdAt: -1 })
        .limit(5)
        .toArray(),
    ]);

    const serviceIds = recentBookingsRaw
      .map((b) => b.serviceId)
      .filter(Boolean);
    const customerIds = recentBookingsRaw
      .map((b) => b.customerId)
      .filter(Boolean);

    const [services, customers] = await Promise.all([
      servicesCollection
        .find(
          { _id: { $in: serviceIds } },
          { projection: { serviceName: 1, images: 1, price: 1, category: 1 } },
        )
        .toArray(),
      usersCollection
        .find(
          { _id: { $in: customerIds } },
          { projection: { name: 1, email: 1, image: 1 } },
        )
        .toArray(),
    ]);

    const serviceMap = new Map(services.map((s) => [s._id.toString(), s]));
    const customerMap = new Map(customers.map((c) => [c._id.toString(), c]));

    const recentBookings = recentBookingsRaw.map((b) => {
      const s = serviceMap.get(b.serviceId?.toString());
      const c = customerMap.get(b.customerId?.toString());
      return {
        _id: b._id.toString(),
        eventDate: b.eventDate,
        eventLocation: b.eventLocation,
        status: b.status,
        createdAt: b.createdAt,
        service: s
          ? {
              id: s._id.toString(),
              serviceName: s.serviceName,
              price: s.price,
              category: s.category,
              image: s.images?.[0] || null,
            }
          : null,
        customer: c
          ? {
              id: c._id.toString(),
              name: c.name || "",
              email: c.email || "",
              image: c.image || null,
            }
          : null,
      };
    });

    const isPremium = isSubscriptionActive(req.user);

    return sendResponse(res, {
      message: "Vendor dashboard stats retrieved successfully",
      data: {
        totalServices,
        activeServices,
        activeSlotCount,
        pendingServices,
        pendingBookings,
        acceptedBookings,
        rejectedBookings,
        totalBookings,
        subscriptionPlan: isPremium ? "premium" : "free",
        subscriptionExpiresAt: req.user.subscriptionExpiresAt,
        maxActiveServices: isPremium ? null : FREE_ACTIVE_SERVICE_LIMIT,
        recentBookings,
      },
    });
  },
);

// Customer Dashboard Overview Stats
router.get(
  "/customer",
  checkAuthenticatedUser,
  verifyCustomer,
  async (req, res) => {
    const customerId = req.user._id;

    const [
      totalBookings,
      pendingBookings,
      acceptedBookings,
      rejectedBookings,
      cancelledBookings,
      recentBookingsRaw,
    ] = await Promise.all([
      bookingsCollection.countDocuments({ customerId }),
      bookingsCollection.countDocuments({ customerId, status: "pending" }),
      bookingsCollection.countDocuments({ customerId, status: "accepted" }),
      bookingsCollection.countDocuments({ customerId, status: "rejected" }),
      bookingsCollection.countDocuments({ customerId, status: "cancelled" }),
      bookingsCollection
        .find({ customerId })
        .sort({ createdAt: -1 })
        .limit(5)
        .toArray(),
    ]);

    const serviceIds = recentBookingsRaw
      .map((b) => b.serviceId)
      .filter(Boolean);
    const vendorIds = recentBookingsRaw.map((b) => b.vendorId).filter(Boolean);

    const [services, vendors] = await Promise.all([
      servicesCollection
        .find(
          { _id: { $in: serviceIds } },
          { projection: { serviceName: 1, images: 1, price: 1, category: 1 } },
        )
        .toArray(),
      usersCollection
        .find(
          { _id: { $in: vendorIds } },
          { projection: { name: 1, businessName: 1, email: 1, image: 1 } },
        )
        .toArray(),
    ]);

    const serviceMap = new Map(services.map((s) => [s._id.toString(), s]));
    const vendorMap = new Map(vendors.map((v) => [v._id.toString(), v]));

    const recentBookings = recentBookingsRaw.map((b) => {
      const s = serviceMap.get(b.serviceId?.toString());
      const v = vendorMap.get(b.vendorId?.toString());
      return {
        _id: b._id.toString(),
        eventDate: b.eventDate,
        eventLocation: b.eventLocation,
        status: b.status,
        createdAt: b.createdAt,
        service: s
          ? {
              id: s._id.toString(),
              serviceName: s.serviceName,
              price: s.price,
              category: s.category,
              image: s.images?.[0] || null,
            }
          : null,
        vendor: v
          ? {
              id: v._id.toString(),
              name: v.name || "",
              businessName: v.businessName || v.name || "",
            }
          : null,
      };
    });

    return sendResponse(res, {
      message: "Customer dashboard stats retrieved successfully",
      data: {
        totalBookings,
        pendingBookings,
        acceptedBookings,
        rejectedBookings,
        cancelledBookings,
        recentBookings,
      },
    });
  },
);

// Admin Dashboard Overview Stats
router.get(
  "/admin",
  checkAuthenticatedUser,
  verifyAdmin,
  async (_req, res) => {
    const [
      totalUsers,
      totalVendors,
      totalCustomers,
      totalServices,
      pendingServices,
      totalTransactions,
      recentUsersRaw,
      recentPendingServicesRaw,
      recentTransactionsRaw,
    ] = await Promise.all([
      usersCollection.countDocuments({}),
      usersCollection.countDocuments({ role: "vendor" }),
      usersCollection.countDocuments({ role: "customer" }),
      servicesCollection.countDocuments({}),
      servicesCollection.countDocuments({ status: "pending" }),
      transactionsCollection.countDocuments({}),
      usersCollection
        .find(
          {},
          { projection: { name: 1, email: 1, role: 1, createdAt: 1, isBlocked: 1 } },
        )
        .sort({ createdAt: -1 })
        .limit(5)
        .toArray(),
      servicesCollection
        .find(
          { status: "pending" },
          {
            projection: {
              serviceName: 1,
              category: 1,
              price: 1,
              location: 1,
              createdAt: 1,
              vendorId: 1,
            },
          },
        )
        .sort({ createdAt: -1 })
        .limit(5)
        .toArray(),
      transactionsCollection
        .find({})
        .sort({ createdAt: -1 })
        .limit(5)
        .toArray(),
    ]);

    const vendorIds = Array.from(
      new Set(
        [
          ...recentPendingServicesRaw.map((s) => s.vendorId?.toString()),
          ...recentTransactionsRaw.map((t) => t.vendorId?.toString()),
        ].filter((id) => id && ObjectId.isValid(id)),
      ),
    ).map((id) => new ObjectId(id));

    const vendors = await usersCollection
      .find(
        { _id: { $in: vendorIds } },
        { projection: { name: 1, businessName: 1, email: 1 } },
      )
      .toArray();
    const vendorMap = new Map(vendors.map((v) => [v._id.toString(), v]));

    return sendResponse(res, {
      message: "Admin dashboard stats retrieved successfully",
      data: {
        totalUsers,
        totalVendors,
        totalCustomers,
        totalServices,
        pendingServices,
        totalTransactions,
        recentUsers: recentUsersRaw.map((u) => ({
          id: u._id.toString(),
          name: u.name || "",
          email: u.email || "",
          role: u.role || "customer",
          isBlocked: Boolean(u.isBlocked),
          createdAt: u.createdAt,
        })),
        recentPendingServices: recentPendingServicesRaw.map((s) => {
          const v = vendorMap.get(s.vendorId?.toString());
          return {
            id: s._id.toString(),
            serviceName: s.serviceName,
            category: s.category,
            price: s.price,
            location: s.location,
            createdAt: s.createdAt,
            vendorName: v ? v.businessName || v.name : "Unknown",
          };
        }),
        recentTransactions: recentTransactionsRaw.map((t) => {
          const v = vendorMap.get(t.vendorId?.toString());
          return {
            id: t._id.toString(),
            plan: t.plan,
            amount: t.amount,
            currency: t.currency,
            status: t.status,
            createdAt: t.createdAt,
            vendorName: v ? v.businessName || v.name : "Unknown",
            vendorEmail: v?.email || "",
          };
        }),
      },
    });
  },
);

export default router;
