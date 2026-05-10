import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import googleAuthRouter from "./google-auth";
import dashboardRouter from "./dashboard";
import sessionsRouter from "./sessions";
import onboardingRouter from "./onboarding";
import diagnosticsRouter from "./diagnostics";
import feedbackRouter from "./feedback";
import guestTrialRouter from "./guest-trial";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use("/auth", googleAuthRouter);
router.use(dashboardRouter);
router.use(sessionsRouter);
router.use(onboardingRouter);
router.use(diagnosticsRouter);
router.use(feedbackRouter);
router.use(guestTrialRouter);

export default router;
