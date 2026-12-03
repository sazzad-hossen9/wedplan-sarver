import { Router } from "express";
import multer from "multer";
import { env } from "../../config/env.js";
import { checkAuthenticatedUser } from "../../middleware/auth.js";
import { ApiError } from "../../utils/ApiError.js";
import { sendResponse } from "../../utils/apiResponse.js";

const router = Router();

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

function createUploader(maxBytes) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes },
    fileFilter(_req, file, cb) {
      if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
        return cb(
          new ApiError(
            400,
            "Invalid file type. Only JPEG, PNG, WEBP, and GIF images are allowed.",
          ),
        );
      }
      cb(null, true);
    },
  });
}

const serviceUploader = createUploader(5 * 1024 * 1024); // 5MB
const avatarUploader = createUploader(2 * 1024 * 1024); // 2MB

async function uploadBufferToImgBB(file) {
  if (!env.IMGBB_API_KEY) {
    throw new ApiError(
      503,
      "Image upload service is not configured on the server (missing IMGBB_API_KEY)",
    );
  }

  if (!file || !file.buffer) {
    throw new ApiError(400, "No image file provided");
  }

  const base64 = file.buffer.toString("base64");
  const body = new URLSearchParams();
  body.set("key", env.IMGBB_API_KEY);
  body.set("image", base64);

  const response = await fetch("https://api.imgbb.com/1/upload", {
    method: "POST",
    body,
  });

  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success || !result?.data?.url) {
    throw new ApiError(
      502,
      result?.error?.message || "Failed to upload image to ImgBB",
    );
  }

  return {
    url: result.data.display_url || result.data.url,
    deleteUrl: result.data.delete_url || null,
    width: result.data.width || null,
    height: result.data.height || null,
  };
}

// Authenticated upload (vendor service images, profile updates)
router.post(
  "/",
  checkAuthenticatedUser,
  serviceUploader.single("image"),
  async (req, res) => {
    const uploaded = await uploadBufferToImgBB(req.file);
    return sendResponse(res, {
      statusCode: 201,
      message: "Image uploaded successfully",
      data: uploaded,
    });
  },
);

// Public avatar upload for Sign Up (strictly 2MB max, image MIME only)
router.post("/avatar", avatarUploader.single("image"), async (req, res) => {
  const uploaded = await uploadBufferToImgBB(req.file);
  return sendResponse(res, {
    statusCode: 201,
    message: "Profile image uploaded successfully",
    data: uploaded,
  });
});

export default router;
