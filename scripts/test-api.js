import assert from "node:assert/strict";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { ObjectId } from "mongodb";
import app from "../src/app.js";
import {
  bookingsCollection,
  closeDB,
  connectDB,
  jwksCollection,
  servicesCollection,
  usersCollection,
} from "../src/config/db.js";
import { env } from "../src/config/env.js";

async function runTests() {
  await connectDB();

  const server = app.listen(0);
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // Generate ephemeral EdDSA key pair and temporarily register public JWK in Better Auth jwks collection
  const { publicKey, privateKey } = await generateKeyPair("EdDSA");
  const publicJwk = await exportJWK(publicKey);
  const testKid = `test-kid-${Date.now()}`;
  publicJwk.kid = testKid;
  publicJwk.alg = "EdDSA";

  const jwkInsert = await jwksCollection.insertOne({
    id: testKid,
    publicKey: JSON.stringify(publicJwk),
    privateKey: "ephemeral-test-only",
    createdAt: new Date(),
  });

  const testPrefix = `test_${Date.now()}`;
  const createdUserIds = [];
  const createdServiceIds = [];
  const createdBookingIds = [];

  async function createTestUser({ name, email, role, businessName = "" }) {
    const res = await usersCollection.insertOne({
      name,
      email,
      emailVerified: true,
      image: null,
      role,
      isBlocked: false,
      businessName,
      subscriptionPlan: "free",
      subscriptionExpiresAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdUserIds.push(res.insertedId);
    return { _id: res.insertedId, id: res.insertedId.toString(), name, email, role };
  }

  async function signUserJwt(user, { expired = false } = {}) {
    const jwt = new SignJWT({
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    })
      .setProtectedHeader({ alg: "EdDSA", kid: testKid })
      .setSubject(user.id)
      .setIssuer(env.BETTER_AUTH_URL)
      .setAudience(env.BETTER_AUTH_URL)
      .setIssuedAt();

    if (expired) {
      jwt.setExpirationTime(Math.floor(Date.now() / 1000) - 60);
    } else {
      jwt.setExpirationTime("15m");
    }
    return jwt.sign(privateKey);
  }

  async function api(path, { method = "GET", token, body } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  }

  try {
    const admin = await createTestUser({
      name: "Test Admin",
      email: `${testPrefix}_admin@wedplan.test`,
      role: "admin",
    });
    const vendorA = await createTestUser({
      name: "Vendor Alpha",
      email: `${testPrefix}_vendora@wedplan.test`,
      role: "vendor",
      businessName: "Alpha Studios",
    });
    const vendorB = await createTestUser({
      name: "Vendor Beta",
      email: `${testPrefix}_vendorb@wedplan.test`,
      role: "vendor",
      businessName: "Beta Catering",
    });
    const customerA = await createTestUser({
      name: "Customer Alice",
      email: `${testPrefix}_custA@wedplan.test`,
      role: "customer",
    });
    const customerB = await createTestUser({
      name: "Customer Bob",
      email: `${testPrefix}_custB@wedplan.test`,
      role: "customer",
    });

    const [adminToken, vendorAToken, vendorBToken, custAToken, custBToken, expiredToken] =
      await Promise.all([
        signUserJwt(admin),
        signUserJwt(vendorA),
        signUserJwt(vendorB),
        signUserJwt(customerA),
        signUserJwt(customerB),
        signUserJwt(customerA, { expired: true }),
      ]);

    // 1. Health check
    const health = await api("/health");
    assert.equal(health.status, 200);
    assert.equal(health.json.success, true);
    console.log("PASS: GET /health");

    // 2. Auth 401 checks (missing, malformed, expired)
    assert.equal((await api("/users/me")).status, 401);
    assert.equal((await api("/users/me", { token: "invalid.jwt.token" })).status, 401);
    assert.equal((await api("/users/me", { token: expiredToken })).status, 401);
    console.log("PASS: 401 on missing, invalid, and expired JWT");

    // 3. Role 403 checks
    assert.equal((await api("/admin/users", { token: custAToken })).status, 403);
    assert.equal((await api("/admin/users", { token: vendorAToken })).status, 403);
    assert.equal((await api("/services/mine", { token: custAToken })).status, 403);
    assert.equal((await api("/stats/vendor", { token: custAToken })).status, 403);
    assert.equal((await api("/stats/admin", { token: vendorAToken })).status, 403);
    console.log("PASS: 403 role enforcement across admin/vendor/customer routes");

    // 4. Vendor creates 3 services (pending by default), 4th blocked by Free plan limit
    const baseServicePayload = {
      category: "Photography & Videography",
      description:
        "Full-day documentary wedding photography with edited gallery and heirloom album.",
      location: "Austin, TX",
      images: ["/images/services/photo-1.jpg"],
    };

    for (let i = 1; i <= 3; i++) {
      const res = await api("/services", {
        method: "POST",
        token: vendorAToken,
        body: {
          ...baseServicePayload,
          serviceName: `Test Photo Package ${i}`,
          price: 1000 * i,
        },
      });
      assert.equal(res.status, 201);
      assert.equal(res.json.data.status, "pending");
      createdServiceIds.push(new ObjectId(res.json.data._id));
    }

    const fourth = await api("/services", {
      method: "POST",
      token: vendorAToken,
      body: {
        ...baseServicePayload,
        serviceName: "Test Photo Package 4",
        price: 4000,
      },
    });
    assert.equal(fourth.status, 403);
    console.log("PASS: Free vendor max 3 active services enforced server-side");

    const service1Id = createdServiceIds[0].toString();
    const service2Id = createdServiceIds[1].toString();

    // 5. Ownership checks (Vendor B cannot update or delete Vendor A's service)
    assert.equal(
      (
        await api(`/services/${service1Id}`, {
          method: "PATCH",
          token: vendorBToken,
          body: { price: 999 },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await api(`/services/${service1Id}`, {
          method: "DELETE",
          token: vendorBToken,
        })
      ).status,
      403,
    );
    // Vendor A cannot self-approve
    assert.equal(
      (
        await api(`/services/${service1Id}`, {
          method: "PATCH",
          token: vendorAToken,
          body: { status: "approved" },
        })
      ).status,
      403,
    );
    console.log("PASS: Service ownership and anti-self-approval checks");

    // 6. Pending service is NOT visible publicly; Admin approves #1 and rejects #2
    assert.equal((await api(`/services/${service1Id}`)).status, 404);

    const approve1 = await api(`/admin/services/${service1Id}/status`, {
      method: "PATCH",
      token: adminToken,
      body: { status: "approved" },
    });
    assert.equal(approve1.status, 200);
    assert.equal(approve1.json.data.status, "approved");

    const reject2 = await api(`/admin/services/${service2Id}/status`, {
      method: "PATCH",
      token: adminToken,
      body: { status: "rejected" },
    });
    assert.equal(reject2.status, 200);
    assert.equal(reject2.json.data.status, "rejected");

    // Approved service visible publicly; rejected still 404 publicly
    assert.equal((await api(`/services/${service1Id}`)).status, 200);
    assert.equal((await api(`/services/${service2Id}`)).status, 404);

    // Search & sort
    const searchRes = await api(
      `/services?search=${encodeURIComponent("Test Photo Package 1")}&sort=price_asc`,
    );
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.json.data.some((s) => s._id === service1Id));
    console.log("PASS: Admin moderation and public browse search/visibility");

    // 7. Booking rules
    const futureDate = "2027-06-15";
    // Admin cannot book
    assert.equal(
      (
        await api("/bookings", {
          method: "POST",
          token: adminToken,
          body: {
            serviceId: service1Id,
            eventDate: futureDate,
            eventLocation: "Austin, TX",
            message: "Admin test",
          },
        })
      ).status,
      403,
    );
    // Vendor cannot book own service
    assert.equal(
      (
        await api("/bookings", {
          method: "POST",
          token: vendorAToken,
          body: {
            serviceId: service1Id,
            eventDate: futureDate,
            eventLocation: "Austin, TX",
            message: "Self book",
          },
        })
      ).status,
      403,
    );
    // Customer A books approved service -> 201 pending
    const bookingRes = await api("/bookings", {
      method: "POST",
      token: custAToken,
      body: {
        serviceId: service1Id,
        eventDate: futureDate,
        eventLocation: "Austin Botanical Garden",
        message: "Looking forward to working together!",
      },
    });
    assert.equal(bookingRes.status, 201);
    assert.equal(bookingRes.json.data.status, "pending");
    const bookingId = bookingRes.json.data._id;
    createdBookingIds.push(new ObjectId(bookingId));

    // Duplicate same-date request by same customer -> 409
    assert.equal(
      (
        await api("/bookings", {
          method: "POST",
          token: custAToken,
          body: {
            serviceId: service1Id,
            eventDate: futureDate,
            eventLocation: "Austin Botanical Garden",
            message: "Duplicate",
          },
        })
      ).status,
      409,
    );

    // Customer B cannot cancel Customer A's booking -> 403
    assert.equal(
      (
        await api(`/bookings/${bookingId}/cancel`, {
          method: "PATCH",
          token: custBToken,
        })
      ).status,
      403,
    );

    // Vendor B cannot accept Vendor A's booking -> 403
    assert.equal(
      (
        await api(`/bookings/${bookingId}/status`, {
          method: "PATCH",
          token: vendorBToken,
          body: { status: "accepted" },
        })
      ).status,
      403,
    );

    // Vendor A accepts booking -> 200
    const acceptRes = await api(`/bookings/${bookingId}/status`, {
      method: "PATCH",
      token: vendorAToken,
      body: { status: "accepted" },
    });
    assert.equal(acceptRes.status, 200);
    assert.equal(acceptRes.json.data.status, "accepted");

    // Vendor A cannot process already accepted booking -> 400
    assert.equal(
      (
        await api(`/bookings/${bookingId}/status`, {
          method: "PATCH",
          token: vendorAToken,
          body: { status: "rejected" },
        })
      ).status,
      400,
    );

    // Customer A cannot cancel already accepted booking -> 400
    assert.equal(
      (
        await api(`/bookings/${bookingId}/cancel`, {
          method: "PATCH",
          token: custAToken,
        })
      ).status,
      400,
    );
    console.log("PASS: Full booking lifecycle, ownership, duplicate, and one-time rules");

    // 8. Profile update security
    const profileOk = await api("/users/me", {
      method: "PATCH",
      token: vendorAToken,
      body: { name: "Vendor Alpha Updated", businessName: "Alpha Wedding Co." },
    });
    assert.equal(profileOk.status, 200);
    assert.equal(profileOk.json.data.businessName, "Alpha Wedding Co.");

    assert.equal(
      (
        await api("/users/me", {
          method: "PATCH",
          token: custAToken,
          body: { role: "admin" },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await api("/users/me", {
          method: "PATCH",
          token: vendorAToken,
          body: { subscriptionPlan: "premium" },
        })
      ).status,
      403,
    );
    console.log("PASS: Profile update protects role and subscriptionPlan");

    // 9. Blocked user enforcement
    const blockRes = await api(`/admin/users/${customerB.id}/block`, {
      method: "PATCH",
      token: adminToken,
      body: { isBlocked: true },
    });
    assert.equal(blockRes.status, 200);
    assert.equal(blockRes.json.data.isBlocked, true);
    assert.equal((await api("/users/me", { token: custBToken })).status, 403);
    console.log("PASS: Blocked user immediately rejected with 403");

    // 10. Stripe webhook rejects unsigned requests (400) and refuses invalid/unconfigured webhook secret
    const badWebhook = await api("/api/webhooks/stripe", {
      method: "POST",
      body: { type: "checkout.session.completed" },
    });
    assert.equal(badWebhook.status, 400);

    const signedWebhookRes = await fetch(`${baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": "t=12345,v1=invalid",
      },
      body: JSON.stringify({ type: "checkout.session.completed" }),
    });
    assert.ok(
      signedWebhookRes.status === 400 || signedWebhookRes.status === 503,
      `Expected 400 or 503 from Stripe webhook, got ${signedWebhookRes.status}`,
    );
    console.log("PASS: Stripe webhook rejects unsigned/invalid or unconfigured requests");

    // 11. Stats endpoints return expected shapes
    const [adminStats, vendorStats, custStats] = await Promise.all([
      api("/stats/admin", { token: adminToken }),
      api("/stats/vendor", { token: vendorAToken }),
      api("/stats/customer", { token: custAToken }),
    ]);
    assert.equal(adminStats.status, 200);
    assert.equal(vendorStats.status, 200);
    assert.equal(custStats.status, 200);
    assert.equal(vendorStats.json.data.acceptedBookings, 1);
    assert.equal(custStats.json.data.acceptedBookings, 1);
    console.log("PASS: Admin, vendor, and customer stats endpoints");

    console.log("\nALL BACKEND API INTEGRATION TESTS PASSED!");
  } finally {
    await Promise.all([
      jwksCollection.deleteOne({ _id: jwkInsert.insertedId }),
      createdBookingIds.length
        ? bookingsCollection.deleteMany({ _id: { $in: createdBookingIds } })
        : Promise.resolve(),
      createdServiceIds.length
        ? servicesCollection.deleteMany({ _id: { $in: createdServiceIds } })
        : Promise.resolve(),
      createdUserIds.length
        ? usersCollection.deleteMany({ _id: { $in: createdUserIds } })
        : Promise.resolve(),
    ]);
    server.close();
    await closeDB();
  }
}

runTests().catch((err) => {
  console.error("TEST SUITE FAILED:", err);
  process.exit(1);
});

