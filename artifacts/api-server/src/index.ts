import http from "http";
import app from "./app";
import { logger } from "./lib/logger";
import { attachGeminiLiveRelay } from "./gemini-live";
import { createGuestTrialRelay } from "./guest-trial-ws";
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

(async () => {
  try {
    const geminiWss = await attachGeminiLiveRelay(httpServer);
    const guestTrialWss = createGuestTrialRelay();

    httpServer.on("upgrade", (request, socket, head) => {
      const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
      if (pathname === "/api/ws/gemini-live") {
        geminiWss.handleUpgrade(request, socket, head, (ws) => {
          geminiWss.emit("connection", ws, request);
        });
      } else if (pathname === "/api/ws/guest-trial") {
        guestTrialWss.handleUpgrade(request, socket, head, (ws) => {
          guestTrialWss.emit("connection", ws, request);
        });
      } else {
        socket.destroy();
      }
    });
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
