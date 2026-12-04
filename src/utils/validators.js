import { ObjectId } from "mongodb";
import { ApiError } from "./ApiError.js";

export const SERVICE_CATEGORIES = [
  "Photography & Videography",
  "Wedding Venues",
  "Decoration & Florist",
  "Catering Services",
  "Makeup & Styling",
  "Wedding Fashion",
];

export const SERVICE_STATUSES = ["pending", "approved", "rejected"];
export const BOOKING_STATUSES = ["pending", "accepted", "rejected", "cancelled"];
export const USER_ROLES = ["customer", "vendor", "admin"];

export function parseObjectId(id, label = "ID") {
  if (!id || typeof id !== "string" || !ObjectId.isValid(id)) {
    throw new ApiError(400, `Invalid ${label}`);
  }
  return new ObjectId(id);
}

export function escapeRegex(value = "") {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isValidImageUrl(value) {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/images/")) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateServiceInput(body = {}, { partial = false } = {}) {
  if (!body || typeof body !== "object") {
    throw new ApiError(400, "Invalid request body");
  }

  const errors = [];
  const clean = {};

  if (!partial || body.serviceName !== undefined) {
    const name = typeof body.serviceName === "string" ? body.serviceName.trim() : "";
    if (name.length < 3 || name.length > 120) {
      errors.push("Service name must be between 3 and 120 characters");
    } else {
      clean.serviceName = name;
    }
  }

  if (!partial || body.category !== undefined) {
    const category = typeof body.category === "string" ? body.category.trim() : "";
    if (!SERVICE_CATEGORIES.includes(category)) {
      errors.push(`Category must be one of: ${SERVICE_CATEGORIES.join(", ")}`);
    } else {
      clean.category = category;
    }
  }

  if (!partial || body.description !== undefined) {
    const description =
      typeof body.description === "string" ? body.description.trim() : "";
    if (description.length < 20 || description.length > 3000) {
      errors.push("Description must be between 20 and 3000 characters");
    } else {
      clean.description = description;
    }
  }

  if (!partial || body.price !== undefined) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price <= 0 || price > 1000000) {
      errors.push("Price must be a positive number up to 1,000,000");
    } else {
      clean.price = Math.round(price * 100) / 100;
    }
  }

  if (!partial || body.location !== undefined) {
    const location = typeof body.location === "string" ? body.location.trim() : "";
    if (location.length < 2 || location.length > 120) {
      errors.push("Location must be between 2 and 120 characters");
    } else {
      clean.location = location;
    }
  }

  if (!partial || body.images !== undefined) {
    const rawImages = Array.isArray(body.images)
      ? body.images
      : typeof body.images === "string" && body.images.trim()
        ? [body.images.trim()]
        : [];
    const validImages = rawImages
      .map((img) => (typeof img === "string" ? img.trim() : ""))
      .filter((img) => isValidImageUrl(img));

    if (validImages.length === 0 || validImages.length > 6) {
      errors.push("Provide between 1 and 6 valid image URLs");
    } else if (validImages.length !== rawImages.length) {
      errors.push("One or more service image URLs are invalid");
    } else {
      clean.images = validImages;
    }
  }

  if (body.isActive !== undefined) {
    if (typeof body.isActive !== "boolean") {
      errors.push("isActive must be a boolean");
    } else {
      clean.isActive = body.isActive;
    }
  }

  if (errors.length > 0) {
    throw new ApiError(400, errors[0], errors);
  }

  return clean;
}

export function validateBookingInput(body = {}) {
  if (!body || typeof body !== "object") {
    throw new ApiError(400, "Invalid request body");
  }

  const errors = [];
  const serviceId = parseObjectId(body.serviceId, "service ID");

  const eventDate =
    typeof body.eventDate === "string" ? body.eventDate.trim() : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
    errors.push("Event date must be in YYYY-MM-DD format");
  } else {
    const parsedDate = new Date(`${eventDate}T00:00:00.000Z`);
    const todayUtc = new Date();
    todayUtc.setUTCHours(0, 0, 0, 0);
    if (Number.isNaN(parsedDate.getTime())) {
      errors.push("Invalid event date");
    } else if (parsedDate < todayUtc) {
      errors.push("Event date cannot be in the past");
    }
  }

  const eventLocation =
    typeof body.eventLocation === "string" ? body.eventLocation.trim() : "";
  if (eventLocation.length < 2 || eventLocation.length > 160) {
    errors.push("Event location must be between 2 and 160 characters");
  }

  const message =
    typeof body.message === "string" ? body.message.trim() : "";
  if (message.length > 1000) {
    errors.push("Additional message must be 1000 characters or fewer");
  }

  if (errors.length > 0) {
    throw new ApiError(400, errors[0], errors);
  }

  return {
    serviceId,
    eventDate,
    eventLocation,
    message,
  };
}

const RESTRICTED_PROFILE_FIELDS = [
  "role",
  "subscriptionPlan",
  "subscriptionExpiresAt",
  "isBlocked",
  "stripeCustomerId",
  "stripeSubscriptionId",
];

export function validateProfileInput(body = {}, role = "customer") {
  if (!body || typeof body !== "object") {
    throw new ApiError(400, "Invalid request body");
  }

  for (const field of RESTRICTED_PROFILE_FIELDS) {
    if (body[field] !== undefined) {
      throw new ApiError(
        403,
        `Forbidden: You cannot modify '${field}' through profile updates`,
      );
    }
  }

  const update = {};
  const errors = [];

  if (body.name !== undefined) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name.length < 2 || name.length > 80) {
      errors.push("Name must be between 2 and 80 characters");
    } else {
      update.name = name;
    }
  }

  if (body.image !== undefined) {
    if (body.image === null || body.image === "") {
      update.image = null;
    } else if (isValidImageUrl(body.image)) {
      update.image = body.image.trim();
    } else {
      errors.push("Profile image must be a valid URL");
    }
  }

  if (body.businessName !== undefined) {
    if (role !== "vendor") {
      errors.push("Only vendors can set a business name");
    } else {
      const businessName =
        typeof body.businessName === "string" ? body.businessName.trim() : "";
      if (businessName.length > 100) {
        errors.push("Business name must be 100 characters or fewer");
      } else {
        update.businessName = businessName;
      }
    }
  }

  if (errors.length > 0) {
    throw new ApiError(400, errors[0], errors);
  }

  if (Object.keys(update).length === 0) {
    throw new ApiError(400, "No valid profile fields provided for update");
  }

  return update;
}

