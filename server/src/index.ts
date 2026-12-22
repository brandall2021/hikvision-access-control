import { env } from "./env.js";
import { startServer } from "./server.js";

async function main() {
  const app = await startServer();
  const shutdown = () => {
    void app.close().catch(() => {
      process.exitCode = 1;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  console.log(`Server listening on http://0.0.0.0:${env.PORT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
