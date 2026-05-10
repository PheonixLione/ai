import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { securityHeaders } from "./lib/security";

const app: Express = express();

// Trust the Cloud Run / GCLB front-end so req.ip reflects the real client
app.set("trust proxy", 1);

app.use(securityHeaders);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          // Strip query string entirely from logs — it can carry secrets
          // (e.g. JWT in the Gemini Live WS upgrade URL).
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(
  cors({
    origin: [
      "https://coachaira.tech",
      "https://www.coachaira.tech",
      "https://chat.coachaira.tech",
      "https://aria-frontend-1070326192395.us-central1.run.app",
      "http://localhost:5173",
      "http://localhost:3000",
    ],
    credentials: true,
  }),
);
// Body size limits — defends against large-payload DoS. JSON bodies in this
// app are tiny (auth credentials, fluency signals, memory updates).
app.use(express.json({ limit: "16kb" }));
app.use(express.urlencoded({ extended: true, limit: "16kb" }));

app.use("/api", router);

export default app;
