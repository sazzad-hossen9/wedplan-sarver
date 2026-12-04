import { ObjectId } from "mongodb";
import {
  connectDB,
  transactionsCollection,
  usersCollection,
} from "../../config/db.js";
import { env } from "../../config/env.js";
import { getStripe } from "../../config/stripe.js";
import { PREMIUM_PRICE_DOLLARS } from "../../utils/subscription.js";

function extractPeriodEndDate(subscription) {
  const rawSeconds =
    subscription?.items?.data?.[0]?.current_period_end ??
    subscription?.current_period_end;
  if (typeof rawSeconds === "number" && Number.isFinite(rawSeconds)) {
    return new Date(rawSeconds * 1000);
  }
  // Default 30-day period fallback
  return new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
}

async function resolveVendorObjectId(metadataVendorId, stripeCustomerId, stripeSubscriptionId) {
  if (metadataVendorId && ObjectId.isValid(metadataVendorId)) {
    return new ObjectId(metadataVendorId);
  }
  if (stripeSubscriptionId) {
    const u = await usersCollection.findOne(
      { stripeSubscriptionId },
      { projection: { _id: 1 } },
    );
    if (u) return u._id;
  }
  if (stripeCustomerId) {
    const u = await usersCollection.findOne(
      { stripeCustomerId },
      { projection: { _id: 1 } },
    );
    if (u) return u._id;
  }
  return null;
}

export async function handleStripeWebhook(req, res) {
  const sig = req.headers["stripe-signature"];
  if (!sig) {
    console.warn("[Stripe Webhook] Rejected (400): Missing stripe-signature header");
    return res.status(400).json({
      success: false,
      message: "Missing stripe-signature header",
    });
  }

  if (!env.STRIPE_WEBHOOK_SECRET) {
    console.error(
      "[Stripe Webhook] Rejected (503): STRIPE_WEBHOOK_SECRET is not set in server .env",
    );
    return res.status(503).json({
      success: false,
      message: "Stripe webhook secret is not configured on the server",
    });
  }

  let stripe;
  let event;
  try {
    stripe = getStripe();
    event = stripe.webhooks.constructEvent(
      req.body,
      sig,
      env.STRIPE_WEBHOOK_SECRET,
    );
  } catch (err) {
    console.error("[Stripe Webhook] Signature verification failed:", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  await connectDB();
  console.log(`[Stripe Webhook] Verified event ${event.id} (${event.type})`);

  try {
    switch (event.type) {
      case "checkout.session.completed": {
        const session = event.data.object;
        if (session.payment_status !== "paid") {
          break;
        }

        const vendorId = await resolveVendorObjectId(
          session.metadata?.vendorId || session.client_reference_id,
          typeof session.customer === "string" ? session.customer : session.customer?.id,
          typeof session.subscription === "string"
            ? session.subscription
            : session.subscription?.id,
        );

        if (!vendorId) {
          console.warn("[Stripe Webhook] checkout.session.completed missing vendorId");
          break;
        }

        const stripeSubscriptionId =
          typeof session.subscription === "string"
            ? session.subscription
            : session.subscription?.id || null;
        const stripeCustomerId =
          typeof session.customer === "string"
            ? session.customer
            : session.customer?.id || null;

        let expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        if (stripeSubscriptionId) {
          try {
            const sub = await stripe.subscriptions.retrieve(stripeSubscriptionId);
            expiresAt = extractPeriodEndDate(sub);
          } catch {
            // Keep default 30-day fallback if subscription fetch fails
          }
        }

        // Record verified transaction idempotently
        await transactionsCollection.updateOne(
          { stripeSessionId: session.id },
          {
            $setOnInsert: {
              vendorId,
              plan: "premium",
              amount:
                typeof session.amount_total === "number"
                  ? session.amount_total / 100
                  : PREMIUM_PRICE_DOLLARS,
              currency: (session.currency || "usd").toLowerCase(),
              stripeSessionId: session.id,
              stripeSubscriptionId,
              status: "paid",
              createdAt: new Date(),
            },
          },
          { upsert: true },
        );

        // Activate vendor Premium plan ONLY after verified webhook confirmation
        await usersCollection.updateOne(
          { _id: vendorId, role: "vendor" },
          {
            $set: {
              subscriptionPlan: "premium",
              subscriptionExpiresAt: expiresAt,
              stripeCustomerId,
              stripeSubscriptionId,
              updatedAt: new Date(),
            },
          },
        );
        console.log(
          `[Stripe Webhook] Activated Premium for vendor ${vendorId.toString()} (session ${session.id})`,
        );
        break;
      }

      case "invoice.paid": {
        const invoice = event.data.object;
        const stripeSubscriptionId =
          typeof invoice.subscription === "string"
            ? invoice.subscription
            : invoice.parent?.subscription_details?.subscription || null;
        const stripeCustomerId =
          typeof invoice.customer === "string" ? invoice.customer : null;

        // Skip initial checkout invoice (already recorded in checkout.session.completed)
        if (invoice.billing_reason === "subscription_create") {
          break;
        }

        const vendorId = await resolveVendorObjectId(
          invoice.parent?.subscription_details?.metadata?.vendorId,
          stripeCustomerId,
          stripeSubscriptionId,
        );
        if (!vendorId) break;

        let expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        if (stripeSubscriptionId) {
          try {
            const sub = await stripe.subscriptions.retrieve(stripeSubscriptionId);
            expiresAt = extractPeriodEndDate(sub);
          } catch {
            // Keep default fallback
          }
        }

        await transactionsCollection.updateOne(
          { stripeSessionId: invoice.id },
          {
            $setOnInsert: {
              vendorId,
              plan: "premium",
              amount:
                typeof invoice.amount_paid === "number"
                  ? invoice.amount_paid / 100
                  : PREMIUM_PRICE_DOLLARS,
              currency: (invoice.currency || "usd").toLowerCase(),
              stripeSessionId: invoice.id,
              stripeSubscriptionId,
              status: "paid",
              createdAt: new Date(),
            },
          },
          { upsert: true },
        );

        await usersCollection.updateOne(
          { _id: vendorId, role: "vendor" },
          {
            $set: {
              subscriptionPlan: "premium",
              subscriptionExpiresAt: expiresAt,
              updatedAt: new Date(),
            },
          },
        );
        break;
      }

      case "invoice.payment_failed": {
        const invoice = event.data.object;
        const stripeSubscriptionId =
          typeof invoice.subscription === "string"
            ? invoice.subscription
            : invoice.parent?.subscription_details?.subscription || null;
        const stripeCustomerId =
          typeof invoice.customer === "string" ? invoice.customer : null;

        const vendorId = await resolveVendorObjectId(
          invoice.parent?.subscription_details?.metadata?.vendorId,
          stripeCustomerId,
          stripeSubscriptionId,
        );
        if (!vendorId) break;

        await transactionsCollection.updateOne(
          { stripeSessionId: `failed_${invoice.id}` },
          {
            $setOnInsert: {
              vendorId,
              plan: "premium",
              amount:
                typeof invoice.amount_due === "number"
                  ? invoice.amount_due / 100
                  : PREMIUM_PRICE_DOLLARS,
              currency: (invoice.currency || "usd").toLowerCase(),
              stripeSessionId: `failed_${invoice.id}`,
              stripeSubscriptionId,
              status: "failed",
              createdAt: new Date(),
            },
          },
          { upsert: true },
        );
        break;
      }

      case "customer.subscription.updated": {
        const subscription = event.data.object;
        const vendorId = await resolveVendorObjectId(
          subscription.metadata?.vendorId,
          typeof subscription.customer === "string" ? subscription.customer : null,
          subscription.id,
        );
        if (!vendorId) break;

        const isActive = ["active", "trialing"].includes(subscription.status);
        const expiresAt = extractPeriodEndDate(subscription);

        await usersCollection.updateOne(
          { _id: vendorId, role: "vendor" },
          {
            $set: {
              subscriptionPlan: isActive ? "premium" : "free",
              subscriptionExpiresAt: isActive ? expiresAt : new Date(),
              stripeSubscriptionId: isActive ? subscription.id : null,
              updatedAt: new Date(),
            },
          },
        );
        break;
      }

      case "customer.subscription.deleted": {
        const subscription = event.data.object;
        const vendorId = await resolveVendorObjectId(
          subscription.metadata?.vendorId,
          typeof subscription.customer === "string" ? subscription.customer : null,
          subscription.id,
        );
        if (!vendorId) break;

        await usersCollection.updateOne(
          { _id: vendorId, role: "vendor" },
          {
            $set: {
              subscriptionPlan: "free",
              subscriptionExpiresAt: new Date(),
              stripeSubscriptionId: null,
              updatedAt: new Date(),
            },
          },
        );
        break;
      }

      default:
        break;
    }
  } catch (err) {
    console.error(`[Stripe Webhook] Error processing ${event.type}:`, err);
    return res.status(500).json({
      success: false,
      message: "Webhook handler error",
    });
  }

  return res.status(200).json({ received: true });
}

