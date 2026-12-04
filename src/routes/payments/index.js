import { Router } from "express";
import { transactionsCollection, usersCollection } from "../../config/db.js";
import { env } from "../../config/env.js";
import { getStripe } from "../../config/stripe.js";
import { checkAuthenticatedUser, verifyVendor } from "../../middleware/auth.js";
import { ApiError } from "../../utils/ApiError.js";
import { sendSuccess } from "../../utils/apiResponse.js";
import {
  PREMIUM_PRICE_CENTS,
  isSubscriptionActive,
} from "../../utils/subscription.js";

const router = Router();

// Vendor: start Stripe Checkout for the Premium plan ($9.99 / month)
router.post(
  "/create-checkout-session",
  checkAuthenticatedUser,
  verifyVendor,
  async (req, res) => {
    // Step 1: Make sure a vendor cannot pay on behalf of another vendor
    if (req.body?.vendorId && String(req.body.vendorId) !== req.user.id) {
      throw new ApiError(
        403,
        "Forbidden: You cannot create a checkout session for another vendor",
      );
    }

    if (isSubscriptionActive(req.user)) {
      throw new ApiError(400, "You already have an active Premium subscription");
    }

    // Step 2: Create Stripe Checkout Session in subscription mode
    const stripe = getStripe();

    const sessionParams = {
      mode: "subscription",
      client_reference_id: req.user.id,
      line_items: [
        {
          price_data: {
            currency: "usd",
            unit_amount: PREMIUM_PRICE_CENTS,
            recurring: { interval: "month" },
            product_data: {
              name: "WedPlan Premium Vendor",
              description:
                "Unlimited active wedding services, Premium Vendor badge, and priority listing.",
            },
          },
          quantity: 1,
        },
      ],
      metadata: {
        vendorId: req.user.id,
        plan: "premium",
      },
      subscription_data: {
        metadata: {
          vendorId: req.user.id,
          plan: "premium",
        },
      },
      success_url: `${env.CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${env.CLIENT_URL}/payment/cancel`,
    };

    if (req.user.stripeCustomerId) {
      sessionParams.customer = req.user.stripeCustomerId;
    } else {
      sessionParams.customer_email = req.user.email;
    }

    const session = await stripe.checkout.sessions.create(sessionParams);

    return sendSuccess(
      res,
      { sessionId: session.id, url: session.url },
      "Stripe Checkout session created",
      201,
    );
  },
);

// Vendor: check current plan & past payment history
router.get(
  "/subscription",
  checkAuthenticatedUser,
  verifyVendor,
  async (req, res) => {
    const [user, transactions] = await Promise.all([
      usersCollection.findOne({ _id: req.user._id }),
      transactionsCollection
        .find({ vendorId: req.user._id })
        .sort({ createdAt: -1 })
        .toArray(),
    ]);

    const isPremium = isSubscriptionActive(user || req.user);

    return sendSuccess(
      res,
      {
        subscriptionPlan: isPremium ? "premium" : "free",
        subscriptionExpiresAt: user?.subscriptionExpiresAt || null,
        isPremium,
        hasStripeSubscription: Boolean(user?.stripeSubscriptionId),
        transactions: transactions.map((t) => ({
          _id: t._id.toString(),
          plan: t.plan,
          amount: t.amount,
          currency: t.currency,
          stripeSessionId: t.stripeSessionId,
          status: t.status,
          createdAt: t.createdAt,
        })),
      },
      "Subscription status retrieved successfully",
    );
  },
);

// Vendor: read-only status check after returning from Stripe Checkout
// Activation happens ONLY in the signed Stripe webhook (/api/webhooks/stripe)
router.get(
  "/session/:sessionId",
  checkAuthenticatedUser,
  verifyVendor,
  async (req, res) => {
    const sessionId = String(req.params.sessionId || "").trim();
    if (!sessionId) {
      throw new ApiError(400, "Session ID is required");
    }

    const [transaction, user] = await Promise.all([
      transactionsCollection.findOne({
        stripeSessionId: sessionId,
        vendorId: req.user._id,
      }),
      usersCollection.findOne({ _id: req.user._id }),
    ]);

    const isPremium = isSubscriptionActive(user || req.user);
    const confirmed = Boolean(
      (transaction && transaction.status === "paid") || isPremium,
    );

    return sendSuccess(
      res,
      {
        confirmed,
        subscriptionPlan: isPremium ? "premium" : "free",
        subscriptionExpiresAt: user?.subscriptionExpiresAt || null,
        transaction: transaction
          ? {
              _id: transaction._id.toString(),
              plan: transaction.plan,
              amount: transaction.amount,
              currency: transaction.currency,
              status: transaction.status,
              createdAt: transaction.createdAt,
            }
          : null,
      },
      confirmed
        ? "Payment confirmed via Stripe webhook"
        : "Waiting for Stripe webhook confirmation",
    );
  },
);

// Vendor: cancel active Stripe subscription at period end
router.post(
  "/cancel-subscription",
  checkAuthenticatedUser,
  verifyVendor,
  async (req, res) => {
    const user = await usersCollection.findOne({ _id: req.user._id });
    if (!user?.stripeSubscriptionId) {
      throw new ApiError(400, "No active Stripe subscription found to cancel");
    }

    const stripe = getStripe();
    const updatedSub = await stripe.subscriptions.update(
      user.stripeSubscriptionId,
      { cancel_at_period_end: true },
    );

    return sendSuccess(
      res,
      {
        cancelAtPeriodEnd: Boolean(updatedSub.cancel_at_period_end),
        subscriptionExpiresAt: user.subscriptionExpiresAt || null,
      },
      "Subscription scheduled to cancel at the end of the current billing period",
    );
  },
);

export default router;
