import { ObjectId } from "mongodb";
import {
  connectDB,
  transactionsCollection,
  usersCollection,
} from "../../config/db.js";
import { env } from "../../config/env.js";
import { getStripe } from "../../config/stripe.js";
import { PREMIUM_PRICE_DOLLARS } from "../../utils/subscription.js";

// Read the billing period end date from Stripe subscription (fallback: +30 days)
function getPeriodEndDate(subscription) {
  const endSeconds =
    subscription?.items?.data?.[0]?.current_period_end ??
    subscription?.current_period_end;

  if (typeof endSeconds === "number" && Number.isFinite(endSeconds)) {
    return new Date(endSeconds * 1000);
  }

  return new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
}

// Find the vendor's MongoDB _id using metadata, Stripe IDs, or email fallback
async function findVendorId({
  metadataVendorId,
  stripeCustomerId,
  stripeSubscriptionId,
  email,
}) {
  if (metadataVendorId && ObjectId.isValid(metadataVendorId)) {
    return new ObjectId(metadataVendorId);
  }

  if (stripeSubscriptionId) {
    const user = await usersCollection.findOne(
      { stripeSubscriptionId },
      { projection: { _id: 1 } },
    );
    if (user) return user._id;
  }

  if (stripeCustomerId) {
    const user = await usersCollection.findOne(
      { stripeCustomerId },
      { projection: { _id: 1 } },
    );
    if (user) return user._id;
  }

  if (email) {
    const user = await usersCollection.findOne(
      { email, role: "vendor" },
      { projection: { _id: 1 } },
    );
    if (user) return user._id;
  }

  return null;
}

export async function handleStripeWebhook(req, res) {
  // Step 1: Check Stripe signature header and webhook secret
  const signature = req.headers["stripe-signature"];
  if (!signature) {
    return res.status(400).json({
      success: false,
      message: "Missing stripe-signature header",
    });
  }

  if (!env.STRIPE_WEBHOOK_SECRET) {
    return res.status(503).json({
      success: false,
      message: "Stripe webhook secret is not configured on the server",
    });
  }

  // Step 2: Verify the raw webhook payload using Stripe SDK
  let stripe;
  let event;
  try {
    stripe = getStripe();
    event = stripe.webhooks.constructEvent(
      req.body,
      signature,
      env.STRIPE_WEBHOOK_SECRET,
    );
  } catch (err) {
    console.error("Stripe webhook signature failed:", err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  await connectDB();

  // Step 3: Process the verified Stripe event
  try {
    if (event.type === "checkout.session.completed") {
      const session = event.data.object;
      if (session.payment_status === "paid") {
        const stripeCustomerId =
          typeof session.customer === "string"
            ? session.customer
            : session.customer?.id || null;
        const stripeSubscriptionId =
          typeof session.subscription === "string"
            ? session.subscription
            : session.subscription?.id || null;

        const vendorId = await findVendorId({
          metadataVendorId:
            session.metadata?.vendorId || session.client_reference_id,
          stripeCustomerId,
          stripeSubscriptionId,
          email: session.customer_email || session.customer_details?.email,
        });

        if (vendorId) {
          let expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
          if (stripeSubscriptionId) {
            try {
              const sub =
                await stripe.subscriptions.retrieve(stripeSubscriptionId);
              expiresAt = getPeriodEndDate(sub);
            } catch {
              // Keep 30-day fallback if subscription fetch fails
            }
          }

          // Save payment transaction (upsert prevents duplicate rows if Stripe retries)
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

          // Upgrade vendor to Premium in MongoDB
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
        }
      }
    } else if (event.type === "invoice.paid") {
      const invoice = event.data.object;

      // Skip the first invoice since checkout.session.completed already saved it
      if (invoice.billing_reason !== "subscription_create") {
        const stripeSubscriptionId =
          typeof invoice.subscription === "string"
            ? invoice.subscription
            : invoice.parent?.subscription_details?.subscription || null;
        const stripeCustomerId =
          typeof invoice.customer === "string" ? invoice.customer : null;

        const vendorId = await findVendorId({
          metadataVendorId:
            invoice.parent?.subscription_details?.metadata?.vendorId,
          stripeCustomerId,
          stripeSubscriptionId,
          email: invoice.customer_email,
        });

        if (vendorId) {
          let expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
          if (stripeSubscriptionId) {
            try {
              const sub =
                await stripe.subscriptions.retrieve(stripeSubscriptionId);
              expiresAt = getPeriodEndDate(sub);
            } catch {
              // Keep 30-day fallback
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
        }
      }
    } else if (event.type === "invoice.payment_failed") {
      const invoice = event.data.object;
      const stripeSubscriptionId =
        typeof invoice.subscription === "string"
          ? invoice.subscription
          : invoice.parent?.subscription_details?.subscription || null;
      const stripeCustomerId =
        typeof invoice.customer === "string" ? invoice.customer : null;

      const vendorId = await findVendorId({
        metadataVendorId:
          invoice.parent?.subscription_details?.metadata?.vendorId,
        stripeCustomerId,
        stripeSubscriptionId,
        email: invoice.customer_email,
      });

      if (vendorId) {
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
      }
    } else if (event.type === "customer.subscription.updated") {
      const subscription = event.data.object;
      const vendorId = await findVendorId({
        metadataVendorId: subscription.metadata?.vendorId,
        stripeCustomerId:
          typeof subscription.customer === "string"
            ? subscription.customer
            : null,
        stripeSubscriptionId: subscription.id,
      });

      if (vendorId) {
        const isActive = ["active", "trialing"].includes(subscription.status);
        const expiresAt = getPeriodEndDate(subscription);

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
      }
    } else if (event.type === "customer.subscription.deleted") {
      const subscription = event.data.object;
      const vendorId = await findVendorId({
        metadataVendorId: subscription.metadata?.vendorId,
        stripeCustomerId:
          typeof subscription.customer === "string"
            ? subscription.customer
            : null,
        stripeSubscriptionId: subscription.id,
      });

      if (vendorId) {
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
      }
    }
  } catch (err) {
    console.error(`Stripe webhook error (${event.type}):`, err);
    return res.status(500).json({
      success: false,
      message: "Webhook handler error",
    });
  }

  return res.status(200).json({ received: true });
}
