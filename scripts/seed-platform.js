import { randomBytes, scrypt } from "node:crypto";
import { env } from "../src/config/env.js";
import {
  bookingsCollection,
  closeDB,
  connectDB,
  getDB,
  servicesCollection,
  testimonialsCollection,
} from "../src/config/db.js";

const SCRYPT_CONFIG = { N: 16384, r: 16, p: 1, dkLen: 64 };

function hashBetterAuthPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return new Promise((resolve, reject) => {
    scrypt(
      password.normalize("NFKC"),
      salt,
      SCRYPT_CONFIG.dkLen,
      {
        N: SCRYPT_CONFIG.N,
        r: SCRYPT_CONFIG.r,
        p: SCRYPT_CONFIG.p,
        maxmem: 128 * SCRYPT_CONFIG.N * SCRYPT_CONFIG.r * 2,
      },
      (err, key) => {
        if (err) return reject(err);
        resolve(`${salt}:${key.toString("hex")}`);
      },
    );
  });
}

async function upsertBetterAuthUser(db, userSpec, passwordHash) {
  const users = db.collection("user");
  const accounts = db.collection("account");
  const now = new Date();
  const email = userSpec.email.toLowerCase();

  let existing = await users.findOne({ email });
  if (!existing) {
    const res = await users.insertOne({
      name: userSpec.name,
      email,
      emailVerified: true,
      image: userSpec.image || null,
      role: userSpec.role,
      isBlocked: false,
      businessName: userSpec.businessName || "",
      // Never activate Premium directly in seed data; use real Stripe Checkout + webhook
      subscriptionPlan: "free",
      subscriptionExpiresAt: null,
      createdAt: now,
      updatedAt: now,
    });
    existing = await users.findOne({ _id: res.insertedId });
    console.log(`Created ${userSpec.role}: ${email}`);
  } else {
    console.log(`Reusing existing ${userSpec.role}: ${email}`);
  }

  const cred = await accounts.findOne({
    userId: existing._id,
    providerId: "credential",
  });
  if (!cred) {
    await accounts.insertOne({
      userId: existing._id,
      accountId: existing._id.toString(),
      providerId: "credential",
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    });
  }
  return existing;
}

async function seedPlatform() {
  const demoPassword = (process.env.SEED_USER_PASSWORD || "").trim();
  if (demoPassword.length < 6) {
    console.error(
      "Set SEED_USER_PASSWORD in .env (at least 6 characters) before running seed:demo.",
    );
    process.exit(1);
  }
  if (!/[A-Z]/.test(demoPassword) || !/[a-z]/.test(demoPassword)) {
    console.warn(
      "Note: SEED_USER_PASSWORD does not contain both uppercase and lowercase letters.",
    );
  }

  await connectDB();
  const db = getDB();
  const passwordHash = await hashBetterAuthPassword(demoPassword);

  // 5 Vendors (each Free initially with <= 3 active services to strictly respect Free plan limits)
  const vendorSpecs = [
    {
      key: "photo",
      name: "Lucas Vance",
      businessName: "Vance Heirloom Photography",
      email: "lucas@vancephoto.wedplan.demo",
      role: "vendor",
      image: "/images/avatars/avatar-4.jpg",
    },
    {
      key: "venue",
      name: "Claire Beaumont",
      businessName: "The Botanical Estate & Gardens",
      email: "claire@botanicalestate.wedplan.demo",
      role: "vendor",
      image: "/images/avatars/avatar-5.jpg",
    },
    {
      key: "floral",
      name: "Elena Rostova",
      businessName: "Olive & Ivory Floral Studio",
      email: "elena@oliveivory.wedplan.demo",
      role: "vendor",
      image: "/images/avatars/avatar-1.jpg",
    },
    {
      key: "catering",
      name: "Marcus Holloway",
      businessName: "Saffron Table Culinary",
      email: "marcus@saffrontable.wedplan.demo",
      role: "vendor",
      image: "/images/avatars/avatar-6.jpg",
    },
    {
      key: "style",
      name: "Amara Chen",
      businessName: "Atelier Lumiere Bridal & Beauty",
      email: "amara@atelierlumiere.wedplan.demo",
      role: "vendor",
      image: "/images/avatars/avatar-3.jpg",
    },
  ];

  const customerSpecs = [
    {
      key: "sarah",
      name: "Sarah Ahmed",
      email: "sarah@customer.wedplan.demo",
      role: "customer",
      image: "/images/avatars/avatar-1.jpg",
    },
    {
      key: "daniel",
      name: "Daniel Morales",
      email: "daniel@customer.wedplan.demo",
      role: "customer",
      image: "/images/avatars/avatar-2.jpg",
    },
    {
      key: "nadia",
      name: "Nadia Rahman",
      email: "nadia@customer.wedplan.demo",
      role: "customer",
      image: "/images/avatars/avatar-3.jpg",
    },
  ];

  const vendors = {};
  for (const spec of vendorSpecs) {
    vendors[spec.key] = await upsertBetterAuthUser(db, spec, passwordHash);
  }

  const customers = {};
  for (const spec of customerSpecs) {
    customers[spec.key] = await upsertBetterAuthUser(db, spec, passwordHash);
  }

  // 15 wedding services across all 6 categories (every Free vendor <= 3 active slots)
  const serviceSpecs = [
    // Photography & Videography (2 approved + 1 pending)
    {
      vendorKey: "photo",
      serviceName: "Golden Hour Documentary Wedding Photography",
      category: "Photography & Videography",
      description:
        "Full-day editorial and candid wedding coverage with two lead photographers, golden hour couple portraits, online high-resolution gallery, and a linen heirloom photo album.",
      price: 3200,
      location: "Austin, TX",
      images: [
        "/images/services/photo-1.jpg",
        "/images/services/photo-2.jpg",
        "/images/services/photo-3.jpg",
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorKey: "photo",
      serviceName: "Cinematic 4K Wedding Highlight Film",
      category: "Photography & Videography",
      description:
        "Story-driven wedding cinematography capturing vows, speeches, and celebration moments in 4K with licensed music scoring, drone venue aerials, and a 60-second teaser reel.",
      price: 2750,
      location: "Napa Valley, CA",
      images: ["/images/services/photo-3.jpg", "/images/services/photo-1.jpg"],
      status: "approved",
      isActive: true,
    },
    {
      vendorKey: "photo",
      serviceName: "Intimate Elopement Film & Polaroid Package",
      category: "Photography & Videography",
      description:
        "Half-day photography tailored for micro-weddings and elopements, including 35mm film rolls, instant Polaroid guest prints, and 48-hour sneak peek delivery.",
      price: 1650,
      location: "Savannah, GA",
      images: ["/images/services/photo-2.jpg", "/images/services/photo-1.jpg"],
      status: "pending",
      isActive: true,
    },

    // Wedding Venues (2 approved + 1 rejected)
    {
      vendorKey: "venue",
      serviceName: "Olive Grove Botanical Garden Estate",
      category: "Wedding Venues",
      description:
        "A serene 12-acre botanical estate featuring stone garden courtyards, olive-tree ceremony lawn, glass conservatory reception pavilion, bridal suite, and capacity for up to 220 guests.",
      price: 6800,
      location: "Sonoma, CA",
      images: [
        "/images/services/venue-1.jpg",
        "/images/services/venue-3.jpg",
        "/images/services/venue-2.jpg",
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorKey: "venue",
      serviceName: "Grand Conservatory Chandelier Ballroom",
      category: "Wedding Venues",
      description:
        "Timeless architectural ballroom illuminated by crystal chandeliers and tall arched windows, complete with cocktail terrace, mahogany Chiavari seating, and valet arrival.",
      price: 5400,
      location: "Charleston, SC",
      images: ["/images/services/venue-2.jpg", "/images/services/venue-1.jpg"],
      status: "approved",
      isActive: true,
    },
    {
      vendorKey: "venue",
      serviceName: "Unverified Backyard Pavilion Rental",
      category: "Wedding Venues",
      description:
        "Basic outdoor tent rental submitted without required venue permit documentation — left rejected to demonstrate admin moderation states.",
      price: 950,
      location: "Dallas, TX",
      images: ["/images/services/venue-3.jpg", "/images/services/venue-1.jpg"],
      status: "rejected",
      isActive: false,
    },

    // Decoration & Florist (2 approved + 1 pending)
    {
      vendorKey: "floral",
      serviceName: "Botanical Ceremony Arch & Aisle Florals",
      category: "Decoration & Florist",
      description:
        "Lush asymmetrical ceremony arch woven with garden roses, olive branches, ruscus greenery, aisle meadow arrangements, and full setup plus post-event breakdown.",
      price: 2400,
      location: "Santa Barbara, CA",
      images: [
        "/images/services/decor-1.jpg",
        "/images/services/decor-3.jpg",
        "/images/services/decor-2.jpg",
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorKey: "floral",
      serviceName: "Candlelit Reception Tablescape & Centerpieces",
      category: "Decoration & Florist",
      description:
        "Complete reception floral design for up to 16 guest tables featuring organic low compote arrangements, brass taper candle holders, and bridal sweetheart table installation.",
      price: 2950,
      location: "Austin, TX",
      images: ["/images/services/decor-2.jpg", "/images/services/decor-3.jpg"],
      status: "approved",
      isActive: true,
    },
    {
      vendorKey: "floral",
      serviceName: "Seasonal Bridal Bouquet & Boutonniere Suite",
      category: "Decoration & Florist",
      description:
        "Hand-tied ivory rose and eucalyptus bridal bouquet, six bridesmaid bouquets, eight boutonnieres, and silk ribbon finishing delivered fresh on your wedding morning.",
      price: 1150,
      location: "Portland, OR",
      images: ["/images/services/decor-3.jpg", "/images/services/decor-1.jpg"],
      status: "pending",
      isActive: true,
    },

    // Catering Services (2 approved)
    {
      vendorKey: "catering",
      serviceName: "Seasonal Farm-to-Table Plated Wedding Banquet",
      category: "Catering Services",
      description:
        "Three-course chef-curated plated dinner for 100 guests featuring seasonal hors d'oeuvres, artisanal bread service, custom dietary menus, and white-glove waitstaff.",
      price: 4900,
      location: "San Francisco, CA",
      images: [
        "/images/services/catering-1.jpg",
        "/images/services/catering-3.jpg",
        "/images/services/catering-2.jpg",
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorKey: "catering",
      serviceName: "Artisan Tiered Floral Wedding Cake & Dessert Bar",
      category: "Catering Services",
      description:
        "Four-tier custom buttercream wedding cake accented with organic pressed botanicals plus a curated petit-four and champagne toast tasting table.",
      price: 1450,
      location: "Chicago, IL",
      images: [
        "/images/services/catering-2.jpg",
        "/images/services/catering-3.jpg",
      ],
      status: "approved",
      isActive: true,
    },

    // Makeup & Styling (1 approved + 1 pending)
    {
      vendorKey: "style",
      serviceName: "Luminous Bridal Makeup & Hair Artistry",
      category: "Makeup & Styling",
      description:
        "On-location luxury bridal beauty experience including pre-wedding skin prep, soft-glam long-wear airbrush makeup, veil placement, and a full bridal preview trial.",
      price: 890,
      location: "New York, NY",
      images: [
        "/images/services/makeup-1.jpg",
        "/images/services/makeup-2.jpg",
        "/images/services/makeup-3.jpg",
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorKey: "style",
      serviceName: "Bridal Party Hair & Editorial Styling Suite",
      category: "Makeup & Styling",
      description:
        "Dedicated bridal suite hair styling and touch-up artistry for the bride and up to five bridesmaids, featuring textured botanical updos, Hollywood waves, and clip-in styling.",
      price: 1120,
      location: "Miami, FL",
      images: [
        "/images/services/makeup-2.jpg",
        "/images/services/makeup-3.jpg",
      ],
      status: "pending",
      isActive: true,
    },

    // Wedding Fashion (2 approved)
    {
      vendorKey: "style",
      serviceName: "Haute Bridal Couture & Custom Lace Gown",
      category: "Wedding Fashion",
      description:
        "Private showroom consultation with European silk and French chantilly lace bridal gowns, custom couture measurements, cathedral veil pairing, and final studio fittings.",
      price: 2900,
      location: "Beverly Hills, CA",
      images: [
        "/images/services/fashion-1.jpg",
        "/images/services/fashion-3.jpg",
      ],
      status: "approved",
      isActive: true,
    },
    {
      vendorKey: "catering",
      serviceName: "Bespoke Groom Tuxedo & Bridal Party Tailoring",
      category: "Wedding Fashion",
      description:
        "Made-to-measure Italian wool tuxedos and tailored evening suits with personal stylist consultation, custom monogramming, and coordinated groomsmen alterations.",
      price: 1380,
      location: "Boston, MA",
      images: [
        "/images/services/fashion-2.jpg",
        "/images/services/fashion-3.jpg",
      ],
      status: "approved",
      isActive: true,
    },
  ];

  // Enforce Free plan max 3 active non-rejected services per vendor in seed data
  const activeCountByVendor = {};
  for (const spec of serviceSpecs) {
    if (spec.isActive && spec.status !== "rejected") {
      activeCountByVendor[spec.vendorKey] =
        (activeCountByVendor[spec.vendorKey] || 0) + 1;
      if (activeCountByVendor[spec.vendorKey] > 3) {
        throw new Error(
          `Seed violates Free plan limit (max 3 active services) for vendor "${spec.vendorKey}"`,
        );
      }
    }
  }

  const insertedServices = [];
  for (const spec of serviceSpecs) {
    const vendor = vendors[spec.vendorKey];
    let existing = await servicesCollection.findOne({
      vendorId: vendor._id,
      serviceName: spec.serviceName,
    });
    if (!existing) {
      const now = new Date();
      const res = await servicesCollection.insertOne({
        vendorId: vendor._id,
        serviceName: spec.serviceName,
        category: spec.category,
        description: spec.description,
        price: spec.price,
        location: spec.location,
        images: spec.images,
        status: spec.status,
        isActive: spec.isActive,
        createdAt: now,
        updatedAt: now,
      });
      existing = await servicesCollection.findOne({ _id: res.insertedId });
      console.log(`Created service [${spec.status}]: ${spec.serviceName}`);
    }
    insertedServices.push(existing);
  }

  // Sample bookings across all 4 statuses: pending, accepted, rejected, cancelled
  const approvedServices = insertedServices.filter(
    (s) => s.status === "approved" && s.isActive,
  );
  const bookingSpecs = [
    {
      service: approvedServices[0],
      customer: customers.sarah,
      eventDate: "2027-05-18",
      eventLocation: "Laguna Gloria Botanical Villa, Austin",
      message:
        "We are planning an intimate 90-guest outdoor garden wedding and love your golden hour editorial style.",
      status: "pending",
    },
    {
      service: approvedServices[2],
      customer: customers.sarah,
      eventDate: "2027-05-18",
      eventLocation: "Sonoma Olive Courtyard",
      message:
        "Looking forward to hosting both our ceremony and candlelit reception under the olive trees.",
      status: "accepted",
    },
    {
      service: approvedServices[4],
      customer: customers.daniel,
      eventDate: "2027-06-22",
      eventLocation: "Santa Barbara Historic Courtyard",
      message:
        "Would love white garden roses with abundant olive foliage for the ceremony arch.",
      status: "accepted",
    },
    {
      service: approvedServices[6],
      customer: customers.daniel,
      eventDate: "2027-07-10",
      eventLocation: "Napa Vineyard Pavilion",
      message: "Requesting vegetarian and Mediterranean plated dinner options.",
      status: "rejected",
    },
    {
      service: approvedServices[8],
      customer: customers.nadia,
      eventDate: "2027-08-14",
      eventLocation: "Manhattan Loft Conservatory",
      message: "Bridal trial plus wedding morning hair and makeup for bride + 3 bridesmaids.",
      status: "cancelled",
    },
    {
      service: approvedServices[9],
      customer: customers.nadia,
      eventDate: "2027-09-05",
      eventLocation: "Beverly Hills Garden Terrace",
      message: "Booking a private bridal couture fitting appointment.",
      status: "pending",
    },
  ];

  for (const spec of bookingSpecs) {
    if (!spec.service || !spec.customer) continue;
    const exists = await bookingsCollection.findOne({
      serviceId: spec.service._id,
      customerId: spec.customer._id,
      eventDate: spec.eventDate,
    });
    if (!exists) {
      const now = new Date();
      await bookingsCollection.insertOne({
        serviceId: spec.service._id,
        vendorId: spec.service.vendorId,
        customerId: spec.customer._id,
        eventDate: spec.eventDate,
        eventLocation: spec.eventLocation,
        message: spec.message,
        status: spec.status,
        createdAt: now,
        updatedAt: now,
      });
      console.log(
        `Created booking [${spec.status}]: ${spec.customer.name} -> ${spec.service.serviceName}`,
      );
    }
  }

  // Seed initial testimonials (idempotent)
  const testimonialSpecs = [
    {
      user: customers.sarah,
      name: "Sarah & Karim Ahmed",
      roleLabel: "Autumn Garden Wedding",
      image: "/images/avatars/avatar-1.jpg",
      rating: 5,
      quote:
        "WedPlan helped us find our botanical garden venue, floral studio, and documentary photographer in one peaceful weekend. Tracking every request in one dashboard removed all the stress.",
    },
    {
      user: vendors.floral,
      name: "Elena Rostova",
      roleLabel: "Olive & Ivory Floral Studio",
      image: "/images/avatars/avatar-5.jpg",
      rating: 5,
      quote:
        "As a wedding florist, the Premium Vendor badge and unlimited service slots brought us three booked spring weddings in our first month.",
    },
    {
      user: customers.daniel,
      name: "Daniel & Maya Morales",
      roleLabel: "Vineyard Celebration",
      image: "/images/avatars/avatar-2.jpg",
      rating: 5,
      quote:
        "Clear pricing, transparent booking statuses, and genuinely verified vendors. Every team we booked through WedPlan delivered beyond our expectations.",
    },
    {
      user: customers.nadia,
      name: "Nadia & Tariq Rahman",
      roleLabel: "Conservatory Reception",
      image: "/images/avatars/avatar-3.jpg",
      rating: 5,
      quote:
        "From our bridal makeup trial to the reception tablescapes, every vendor responded quickly and kept our wedding timeline effortless.",
    },
    {
      user: vendors.photo,
      name: "Lucas Vance",
      roleLabel: "Vance Heirloom Photography",
      image: "/images/avatars/avatar-4.jpg",
      rating: 5,
      quote:
        "Having all couple inquiries organized by event date and location makes managing our wedding calendar so much smoother.",
    },
  ];

  for (const spec of testimonialSpecs) {
    const exists = await testimonialsCollection.findOne({
      name: spec.name,
      quote: spec.quote,
    });
    if (!exists) {
      await testimonialsCollection.insertOne({
        userId: spec.user?._id || null,
        name: spec.name,
        roleLabel: spec.roleLabel,
        image: spec.image,
        rating: spec.rating,
        quote: spec.quote,
        createdAt: new Date(),
      });
      console.log(`Created testimonial: ${spec.name}`);
    }
  }

  console.log(
    `\nDemo seed complete for database "${env.DB_NAME}"! All 6 categories, statuses, sample bookings, and testimonials are ready.`,
  );
}

seedPlatform()
  .catch((err) => {
    console.error("Demo seed failed:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDB();
  });

