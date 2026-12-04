import app from "./app.js";
import { env } from "./config/env.js";
import { connectDB, closeDB } from "./config/db.js";

async function startServer() {
  await connectDB();
  console.log(`Connected to MongoDB (${env.DB_NAME})`);

  const server = app.listen(env.PORT, () => {
    console.log(`WedPlan server listening on port ${env.PORT}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await closeDB();
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error("Failed to start WedPlan server:", err);
    process.exit(1);
  });
}

export default app;

