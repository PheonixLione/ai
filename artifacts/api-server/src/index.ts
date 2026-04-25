import http from "http";
import app from "./app";
import { logger } from "./lib/logger";
import { attachGeminiLiveRelay } from "./gemini-live";
import { initDb } from "./db";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const httpServer = http.createServer(app);

// Await VAD loading before starting the HTTP server.
// attachGeminiLiveRelay is async: it loads the Silero VAD model, attaches the
// WebSocket relay, and only then resolves — so no connection can arrive before
// vadSession is confirmed (null or ready).
(async () => {
  try {
    await attachGeminiLiveRelay(httpServer);
  } catch (err) {
    logger.error({ err }, "Failed to initialise Gemini Live relay — exiting");
    process.exit(1);
  }

  initDb().catch((err) => logger.error({ err }, "Failed to initialize database"));

  httpServer.listen(port, () => {
    logger.info({ port }, "Server listening");
  });

  httpServer.on("error", (err: NodeJS.ErrnoException) => {
    logger.error({ err }, "Error starting server");
    process.exit(1);
  });
})();
