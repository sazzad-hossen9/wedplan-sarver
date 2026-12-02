import { Router } from "express";
import { ObjectId } from "mongodb";
import {
  bookingsCollection,
  servicesCollection,
  usersCollection,
} from "../../config/db.js";
import {
  checkAuthenticatedUser,
  verifyCustomer,
  verifyVendor,
} from "../../middleware/auth.js";
import { ApiError } from "../../utils/ApiError.js";
import { sendResponse } from "../../utils/apiResponse.js";
import { isSubscriptionActive } from "../../utils/subscription.js";
import {
  BOOKING_STATUSES,
  parseObjectId,
  validateBookingInput,
} from "../../utils/validators.js";

const router = Router();

async function enrichBookings(bookings) {
  if (!bookings || bookings.length === 0) return [];

  const serviceIds = Array.from(
    new Set(
      bookings
        .map((b) => b.serviceId?.toString())
        .filter((id) => id && ObjectId.isValid(id)),
    ),
  ).map((id) => new ObjectId(id));

  const userIds = Array.from(
    new Set(
      bookings
        .flatMap((b) => [b.vendorId?.toString(), b.customerId?.toString()])
        .filter((id) => id && ObjectId.isValid(id)),
    ),
  ).map((id) => new ObjectId(id));

  const [services, users] = await Promise.all([
    servicesCollection
      .find(
        { _id: { $in: serviceIds } },
        {
          projection: {
            serviceName: 1,
            category: 1,
            price: 1,
            location: 1,
            images: 1,
            status: 1,
            isActive: 1,
          },
        },
      )
      .toArray(),
    usersCollection
      .find(
        { _id: { $in: userIds } },
        {
          projection: {
            name: 1,
            email: 1,
            image: 1,
            businessName: 1,
            subscriptionPlan: 1,
            subscriptionExpiresAt: 1,
          },
        },
      )
      .toArray(),
  ]);

  const serviceMap = new Map(services.map((s) => [s._id.toString(), s]));
  const userMap = new Map(users.map((u) => [u._id.toString(), u]));

  return bookings.map((b) => {
    const s = serviceMap.get(b.serviceId?.toString());
    const v = userMap.get(b.vendorId?.toString());
    const c = userMap.get(b.customerId?.toString());

    return {
      _id: b._id.toString(),
      serviceId: b.serviceId?.toString() || "",
      vendorId: b.vendorId?.toString() || "",
      customerId: b.customerId?.toString() || "",
      eventDate: b.eventDate,
      eventLocation: b.eventLocation,
      message: b.message || "",
      status: b.status,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      service: s
        ? {
            id: s._id.toString(),
            serviceName: s.serviceName,
            category: s.category,
            price: s.price,
            location: s.location,
            images: s.images || [],
          }
        : null,
      vendor: v
        ? {
            id: v._id.toString(),
            name: v.name || "",
            businessName: v.businessName || v.name || "",
            email: v.email || "",
            image: v.image || null,
            isPremium: isSubscriptionActive(v),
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
}

// Create a booking request (authenticated customers only; blocks admins and self-booking)
router.post("/", checkAuthenticatedUser, async (req, res) => {
  if (req.user.role === "admin") {
    throw new ApiError(403, "Admins cannot submit booking requests");
  }

  const { serviceId, eventDate, eventLocation, message } = validateBookingInput(
    req.body,
  );

  const service = await servicesCollection.findOne({ _id: serviceId });
  if (!service) {
    throw new ApiError(404, "Service not found");
  }

  if (service.vendorId.toString() === req.user.id) {
    throw new ApiError(403, "Vendors cannot book their own services");
  }

  if (req.user.role !== "customer") {
    throw new ApiError(403, "Only customer accounts can submit booking requests");
  }

  if (service.status !== "approved" || !service.isActive) {
    throw new ApiError(
      400,
      "This service is not currently approved and active for booking",
    );
  }

  const vendor = await usersCollection.findOne(
    { _id: service.vendorId },
    { projection: { isBlocked: 1 } },
  );
  if (!vendor || vendor.isBlocked) {
    throw new ApiError(400, "This vendor is currently unavailable for bookings");
  }

  // Prevent duplicate active booking request by same customer for same service & date
  const duplicateByCustomer = await bookingsCollection.findOne({
    serviceId,
    customerId: req.user._id,
    eventDate,
    status: { $in: ["pending", "accepted"] },
  });
  if (duplicateByCustomer) {
    throw new ApiError(
      409,
      "You already have an active booking request for this service on the selected date",
    );
  }

  // Prevent booking a service on a date already accepted for another customer
  const alreadyBooked = await bookingsCollection.findOne({
    serviceId,
    eventDate,
    status: "accepted",
  });
  if (alreadyBooked) {
    throw new ApiError(
      409,
      "This service is already booked on the selected date. Please choose another date.",
    );
  }

  const now = new Date();
  const doc = {
    serviceId,
    vendorId: service.vendorId,
    customerId: req.user._id,
    eventDate,
    eventLocation,
    message,
    status: "pending",
    createdAt: now,
    updatedAt: now,
  };

  const result = await bookingsCollection.insertOne(doc);
  const [enriched] = await enrichBookings([{ ...doc, _id: result.insertedId }]);

  return sendResponse(res, {
    statusCode: 201,
    message: "Booking request submitted successfully",
    data: enriched,
  });
});

// Customer: list own bookings
router.get(
  "/customer",
  checkAuthenticatedUser,
  verifyCustomer,
  async (req, res) => {
    const { status = "" } = req.query;
    const filter = { customerId: req.user._id };

    if (typeof status === "string" && BOOKING_STATUSES.includes(status.trim())) {
      filter.status = status.trim();
    }

    const rawBookings = await bookingsCollection
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    const bookings = await enrichBookings(rawBookings);

    return sendResponse(res, {
      message: "Customer bookings retrieved successfully",
      data: bookings,
    });
  },
);

// Vendor: list booking requests for vendor's services
router.get(
  "/vendor",
  checkAuthenticatedUser,
  verifyVendor,
  async (req, res) => {
    const { status = "" } = req.query;
    const filter = { vendorId: req.user._id };

    if (typeof status === "string" && BOOKING_STATUSES.includes(status.trim())) {
      filter.status = status.trim();
    }

    const rawBookings = await bookingsCollection
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();

    const bookings = await enrichBookings(rawBookings);

    return sendResponse(res, {
      message: "Vendor booking requests retrieved successfully",
      data: bookings,
    });
  },
);

// Get single booking detail (customer owner, vendor owner, or admin)
router.get("/:id", checkAuthenticatedUser, async (req, res) => {
  const bookingId = parseObjectId(req.params.id, "booking ID");
  const booking = await bookingsCollection.findOne({ _id: bookingId });

  if (!booking) {
    throw new ApiError(404, "Booking not found");
  }

  const isCustomerOwner = booking.customerId.toString() === req.user.id;
  const isVendorOwner = booking.vendorId.toString() === req.user.id;
  const isAdmin = req.user.role === "admin";

  if (!isCustomerOwner && !isVendorOwner && !isAdmin) {
    throw new ApiError(403, "Forbidden: You cannot view this booking");
  }

  const [enriched] = await enrichBookings([booking]);

  return sendResponse(res, {
    message: "Booking retrieved successfully",
    data: enriched,
  });
});

// Customer: cancel own pending booking
router.patch(
  "/:id/cancel",
  checkAuthenticatedUser,
  verifyCustomer,
  async (req, res) => {
    const bookingId = parseObjectId(req.params.id, "booking ID");
    const existing = await bookingsCollection.findOne({ _id: bookingId });

    if (!existing) {
      throw new ApiError(404, "Booking not found");
    }

    if (existing.customerId.toString() !== req.user.id) {
      throw new ApiError(
        403,
        "Forbidden: You can only cancel your own booking requests",
      );
    }

    if (existing.status !== "pending") {
      throw new ApiError(
        400,
        `Cannot cancel a booking that is already ${existing.status}`,
      );
    }

    const updated = await bookingsCollection.findOneAndUpdate(
      { _id: bookingId, customerId: req.user._id, status: "pending" },
      { $set: { status: "cancelled", updatedAt: new Date() } },
      { returnDocument: "after" },
    );

    if (!updated) {
      throw new ApiError(400, "Booking is no longer pending");
    }

    const [enriched] = await enrichBookings([updated]);

    return sendResponse(res, {
      message: "Booking request cancelled successfully",
      data: enriched,
    });
  },
);

// Vendor: accept or reject a pending booking request (one-time only)
router.patch(
  "/:id/status",
  checkAuthenticatedUser,
  verifyVendor,
  async (req, res) => {
    const bookingId = parseObjectId(req.params.id, "booking ID");
    const nextStatus =
      typeof req.body?.status === "string" ? req.body.status.trim() : "";

    if (!["accepted", "rejected"].includes(nextStatus)) {
      throw new ApiError(400, "Status must be either 'accepted' or 'rejected'");
    }

    const existing = await bookingsCollection.findOne({ _id: bookingId });
    if (!existing) {
      throw new ApiError(404, "Booking request not found");
    }

    if (existing.vendorId.toString() !== req.user.id) {
      throw new ApiError(
        403,
        "Forbidden: You can only manage booking requests for your own services",
      );
    }

    if (existing.status !== "pending") {
      throw new ApiError(
        400,
        `Booking request has already been ${existing.status} and cannot be processed again`,
      );
    }

    if (nextStatus === "accepted") {
      const conflict = await bookingsCollection.findOne({
        _id: { $ne: bookingId },
        serviceId: existing.serviceId,
        eventDate: existing.eventDate,
        status: "accepted",
      });
      if (conflict) {
        throw new ApiError(
          409,
          "Another booking for this service on the same date has already been accepted",
        );
      }
    }

    const updated = await bookingsCollection.findOneAndUpdate(
      { _id: bookingId, vendorId: req.user._id, status: "pending" },
      { $set: { status: nextStatus, updatedAt: new Date() } },
      { returnDocument: "after" },
    );

    if (!updated) {
      throw new ApiError(400, "Booking request was already processed");
    }

    const [enriched] = await enrichBookings([updated]);

    return sendResponse(res, {
      message: `Booking request ${nextStatus} successfully`,
      data: enriched,
    });
  },
);

export default router;
