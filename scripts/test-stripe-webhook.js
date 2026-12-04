import assert from "node:assert/strict";
import Stripe from "stripe";
import app from "../src/app.js";
import {
  closeDB,
  connectDB,
  transactionsCollection,
  usersCollection,
} from "../src/config/db.js";
import { env } from "../src/config/env.js";

const TARGET_VENDOR_EMAIL = "lucas@vancephoto.wedplan.demo";

async function resolveWebhookEndpoint() {
  const localUrl = `http://localhost:${env.PORT}/api/webhooks/stripe`;
  try {
    const probe = await fetch(localUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": "t=1,v1=probe",
      },
      body: "{}",
      signal: AbortSignal.timeout(2500),
    });
    // If localhost:5000 is running AND already reloaded the updated STRIPE_WEBHOOK_SECRET,
    // an invalid signature returns 400 (whereas an un-restarted server without the secret returns 503).
    if (probe.status === 400) {
      return { url: localUrl, ephemeralServer: null, usedLive5000: true };
    }
    console.log(
      `Note: ${localUrl} returned ${probe.status} (running server has not yet been restarted with the new STRIPE_WEBHOOK_SECRET). Using an in-process Express instance for this verification run.`,
    );
  } catch {
    console.log(
      `Note: ${localUrl} is not currently running. Using an in-process Express instance for this verification run.`,
    );
  }

  const ephemeralServer = app.listen(0);
  const { port } = ephemeralServer.address();
  return {
    url: `http://127.0.0.1:${port}/api/webhooks/stripe`,
    ephemeralServer,
    usedLive5000: false,
  };
}

async function main() {
  if (!env.STRIPE_WEBHOOK_SECRET || !env.STRIPE_WEBHOOK_SECRET.startsWith("whsec_")) {
    throw new Error(
      "STRIPE_WEBHOOK_SECRET must be set (starting with whsec_) in webplan-server/.env",
    );
  }

  await connectDB();

  const vendorBefore = await usersCollection.findOne({
    email: TARGET_VENDOR_EMAIL,
    role: "vendor",
  });
  assert.ok(vendorBefore, `Seeded vendor ${TARGET_VENDOR_EMAIL} not found in DB`);
  assert.equal(
    vendorBefore.subscriptionPlan,
    "free",
    `Expected ${TARGET_VENDOR_EMAIL} to start as 'free', got '${vendorBefore.subscriptionPlan}'`,
  );

  const stripe = new Stripe(env.STRIPE_SECRET_KEY || "sk_test_placeholder");
  const { url: webhookUrl, ephemeralServer, usedLive5000 } =
    await resolveWebhookEndpoint();

  const testSessionId = `cs_test_local_webhook_${Date.now()}`;
  const testSubId = `sub_test_local_webhook_${Date.now()}`;
  const testCusId = `cus_test_local_webhook_${Date.now()}`;

  const eventPayload = JSON.stringify({
    id: `evt_test_local_${Date.now()}`,
    object: "event",
    api_version: "2026-09-30.endive",
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    type: "checkout.session.completed",
    data: {
      object: {
        id: testSessionId,
        object: "checkout.session",
        mode: "subscription",
        status: "complete",
        payment_status: "paid",
        amount_total: 999,
        currency: "usd",
        customer: testCusId,
        customer_email: vendorBefore.email,
        subscription: testSubId,
        client_reference_id: vendorBefore._id.toString(),
        metadata: {
          vendorId: vendorBefore._id.toString(),
          plan: "premium",
        },
      },
    },
  });

  try {
    console.log(`Target vendor: ${TARGET_VENDOR_EMAIL} (${vendorBefore._id.toString()})`);
    console.log(`Webhook URL: ${webhookUrl} (existing :5000 used=${usedLive5000})`);

    // 1. Test WRONG signature -> must return 400 and make zero DB changes
    const wrongSigHeader = stripe.webhooks.generateTestHeaderString({
      payload: eventPayload,
      secret: "whsec_wrong_signature_secret_000000",
    });
    const badRes = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": wrongSigHeader,
      },
      body: eventPayload,
    });
    assert.equal(
      badRes.status,
      400,
      `Expected 400 for invalid signature, got ${badRes.status}`,
    );
    const txAfterBad = await transactionsCollection.countDocuments({
      stripeSessionId: testSessionId,
    });
    const vendorAfterBad = await usersCollection.findOne({ _id: vendorBefore._id });
    assert.equal(txAfterBad, 0);
    assert.equal(vendorAfterBad.subscriptionPlan, "free");
    console.log("PASS [1/4]: Wrong Stripe signature rejected with HTTP 400 (no DB mutation)");

    // 2. Test VALID signed checkout.session.completed (1st delivery) -> 200, vendor becomes premium, 1 paid tx saved
    const validSigHeader = stripe.webhooks.generateTestHeaderString({
      payload: eventPayload,
      secret: env.STRIPE_WEBHOOK_SECRET,
    });
    const firstRes = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": validSigHeader,
      },
      body: eventPayload,
    });
    const firstJson = await firstRes.json();
    assert.equal(firstRes.status, 200, `Expected 200, got ${firstRes.status}`);
    assert.equal(firstJson.received, true);

    const vendorAfterFirst = await usersCollection.findOne({ _id: vendorBefore._id });
    const txsAfterFirst = await transactionsCollection
      .find({ stripeSessionId: testSessionId })
      .toArray();

    assert.equal(vendorAfterFirst.subscriptionPlan, "premium");
    assert.ok(
      vendorAfterFirst.subscriptionExpiresAt instanceof Date &&
        vendorAfterFirst.subscriptionExpiresAt.getTime() > Date.now(),
      "Expected future subscriptionExpiresAt date",
    );
    assert.equal(txsAfterFirst.length, 1);
    assert.equal(txsAfterFirst[0].status, "paid");
    assert.equal(txsAfterFirst[0].amount, 9.99);
    assert.equal(txsAfterFirst[0].currency, "usd");
    assert.equal(txsAfterFirst[0].plan, "premium");
    console.log(
      `PASS [2/4]: Valid signed webhook returned HTTP 200 -> vendor=${vendorAfterFirst.email} is now plan='${vendorAfterFirst.subscriptionPlan}', expiresAt=${vendorAfterFirst.subscriptionExpiresAt.toISOString()}, saved 1 paid transaction ($${txsAfterFirst[0].amount} ${txsAfterFirst[0].currency})`,
    );

    // 3. Test IDEMPOTENCY (send the exact same signed event a 2nd time) -> 200, still ONLY 1 transaction
    const secondRes = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": validSigHeader,
      },
      body: eventPayload,
    });
    assert.equal(secondRes.status, 200);
    const txCountAfterSecond = await transactionsCollection.countDocuments({
      stripeSessionId: testSessionId,
    });
    assert.equal(
      txCountAfterSecond,
      1,
      `Expected idempotent 1 transaction, found ${txCountAfterSecond}`,
    );
    console.log(
      "PASS [3/4]: Duplicate signed webhook delivery returned HTTP 200 and kept exactly 1 transaction (idempotent)",
    );

    // 4. Reset vendor cleanly back to Free & delete the synthetic test transaction
    await usersCollection.updateOne(
      { _id: vendorBefore._id },
      {
        $set: {
          subscriptionPlan: "free",
          subscriptionExpiresAt: null,
          stripeCustomerId: null,
          stripeSubscriptionId: null,
          updatedAt: new Date(),
        },
      },
    );
    await transactionsCollection.deleteOne({ stripeSessionId: testSessionId });

    const vendorReset = await usersCollection.findOne({ _id: vendorBefore._id });
    const remainingTestTx = await transactionsCollection.countDocuments({
      stripeSessionId: testSessionId,
    });
    const totalPremiumVendors = await usersCollection.countDocuments({
      subscriptionPlan: "premium",
    });
    assert.equal(vendorReset.subscriptionPlan, "free");
    assert.equal(vendorReset.subscriptionExpiresAt, null);
    assert.equal(remainingTestTx, 0);
    assert.equal(totalPremiumVendors, 0);
    console.log(
      `PASS [4/4]: Reset ${TARGET_VENDOR_EMAIL} back to plan='free' and removed synthetic test transaction (premium vendors in DB: ${totalPremiumVendors})`,
    );

    console.log("\nALL SIGNED STRIPE WEBHOOK TESTS PASSED!");
  } finally {
    if (ephemeralServer) {
      ephemeralServer.close();
    }
    await closeDB();
  }
}

main().catch((err) => {
  console.error("WEBHOOK TEST FAILED:", err);
  process.exit(1);
});

