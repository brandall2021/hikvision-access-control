import { buildApp } from "./app.js";
import { env } from "./env.js";
import { seedAdminIfNone } from "./services/userService.js";

async function main() {
  await seedAdminIfNone();
  const app = await buildApp();
  await app.listen({ port: env.PORT, host: "0.0.0.0" });
  console.log(`Server listening on http://0.0.0.0:${env.PORT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
