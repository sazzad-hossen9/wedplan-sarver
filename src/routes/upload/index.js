import { Router } from "express";
import multer from "multer";
import { env } from "../../config/env.js";
import { checkAuthenticatedUser } from "../../middleware/auth.js";
import { ApiError } from "../../utils/ApiError.js";
import { sendSuccess } from "../../utils/apiResponse.js";

const router = Router();

const ALLOWED_TYPES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);

function makeUploader(maxBytes) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes },
    fileFilter(_req, file, cb) {
      if (!ALLOWED_TYPES.has(file.mimetype)) {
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

const serviceUpload = makeUploader(5 * 1024 * 1024); // 5 MB
const avatarUpload = makeUploader(2 * 1024 * 1024); // 2 MB

async function uploadToImgBB(file) {
  if (!env.IMGBB_API_KEY) {
    throw new ApiError(503, "Image upload is not configured on the server");
  }

  if (!file || !file.buffer) {
    throw new ApiError(400, "No image file provided");
  }

  const body = new URLSearchParams();
  body.set("key", env.IMGBB_API_KEY);
  body.set("image", file.buffer.toString("base64"));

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

// Logged-in user image upload (services & profile photos)
router.post(
  "/",
  checkAuthenticatedUser,
  serviceUpload.single("image"),
  async (req, res) => {
    const uploaded = await uploadToImgBB(req.file);
    return sendSuccess(res, uploaded, "Image uploaded successfully", 201);
  },
);

// Public avatar upload used during Sign Up (max 2 MB)
router.post("/avatar", avatarUpload.single("image"), async (req, res) => {
  const uploaded = await uploadToImgBB(req.file);
  return sendSuccess(res, uploaded, "Profile image uploaded successfully", 201);
});

export default router;
