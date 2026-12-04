import Stripe from "stripe";
import { env } from "./env.js";
import { ApiError } from "../utils/ApiError.js";

let stripeInstance = null;

export function getStripe() {
  if (!env.STRIPE_SECRET_KEY) {
    throw new ApiError(
      503,
      "Stripe is not configured on the server (missing STRIPE_SECRET_KEY)",
    );
  }
  if (!stripeInstance) {
    stripeInstance = new Stripe(env.STRIPE_SECRET_KEY);
  }
  return stripeInstance;
}

