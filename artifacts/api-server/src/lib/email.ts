import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import { logger } from "./logger";

// Configure email sending via Cloud Run env vars.
//
// Priority order, first match wins:
//   1. SMTP_HOST + SMTP_USER + SMTP_PASS + EMAIL_FROM
//      → use SMTP (Gmail App Password, custom domain SMTP, etc.)
//   2. RESEND_API_KEY + EMAIL_FROM
//      → use Resend's HTTP API (requires verified sending domain in Resend).
//   3. Neither set → log the verification code to the server log.
//      Useful for dev / pre-launch testing. NOT for production.
//
// Required for any path: EMAIL_FROM, e.g. 'Coach Aria <verify@yourdomain.com>'.
const SMTP_HOST = process.env.SMTP_HOST;
const SMTP_PORT = process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : 587;
const SMTP_USER = process.env.SMTP_USER;
const SMTP_PASS = process.env.SMTP_PASS;
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const EMAIL_FROM = process.env.EMAIL_FROM;
const APP_NAME = "Coach Aira";

let smtpTransporter: Transporter | null = null;
function getSmtpTransporter(): Transporter | null {
  if (smtpTransporter) return smtpTransporter;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return null;
  smtpTransporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465, // implicit TLS on 465; STARTTLS on 587 / others
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
  return smtpTransporter;
}

function buildEmailContent(code: string): { subject: string; text: string; html: string } {
  const subject = `Your ${APP_NAME} verification code: ${code}`;
  const text = `Your ${APP_NAME} verification code is: ${code}\n\nThis code expires in 15 minutes. If you didn't request this, you can safely ignore this email.\n\n— ${APP_NAME}`;
  const html = `<!DOCTYPE html>
<html><body style="margin:0;font-family:-apple-system,'Segoe UI',sans-serif;background:#FDFAF5;padding:40px 20px;color:#0F0D0B;">
  <div style="max-width:440px;margin:0 auto;background:#fff;border-radius:16px;padding:32px;border:1px solid #D4C9B8;">
    <p style="font-family:monospace;font-size:11px;letter-spacing:3px;text-transform:uppercase;color:#524D47;margin:0 0 8px;">${APP_NAME}</p>
    <h1 style="font-size:18px;margin:0 0 16px;font-weight:700;color:#0F0D0B;">Verification code</h1>
    <p style="line-height:1.6;color:#2D2A26;font-size:14px;margin:0 0 20px;">Enter this code in the app to finish signing in:</p>
    <div style="font-family:monospace;font-size:36px;font-weight:700;letter-spacing:10px;text-align:center;padding:24px;background:#FFF5F2;border-radius:12px;margin:20px 0;color:#E76F51;">${code}</div>
    <p style="line-height:1.6;color:#524D47;font-size:13px;margin:0;">This code expires in 15 minutes. If you didn't request this, you can safely ignore this email.</p>
  </div>
</body></html>`;
  return { subject, text, html };
}

async function sendViaSmtp(to: string, code: string): Promise<void> {
  const t = getSmtpTransporter();
  if (!t || !EMAIL_FROM) throw new Error("SMTP not configured");
  const { subject, text, html } = buildEmailContent(code);
  await t.sendMail({ from: EMAIL_FROM, to, subject, text, html });
  logger.info({ to, transport: "smtp" }, "Verification email sent");
}

async function sendViaResend(to: string, code: string): Promise<void> {
  if (!RESEND_API_KEY || !EMAIL_FROM) throw new Error("Resend not configured");
  const { subject, text, html } = buildEmailContent(code);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from: EMAIL_FROM, to, subject, text, html }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Resend HTTP ${res.status}: ${body}`);
  }
  logger.info({ to, transport: "resend" }, "Verification email sent");
}

export async function sendVerificationCodeEmail(to: string, code: string): Promise<void> {
  // Try SMTP first (most flexible / supports Gmail App Password)
  if (SMTP_HOST && SMTP_USER && SMTP_PASS && EMAIL_FROM) {
    try {
      await sendViaSmtp(to, code);
      return;
    } catch (err) {
      logger.error({ err, to }, "SMTP send failed");
      throw err;
    }
  }
  // Fall back to Resend HTTP API
  if (RESEND_API_KEY && EMAIL_FROM) {
    try {
      await sendViaResend(to, code);
      return;
    } catch (err) {
      logger.error({ err, to }, "Resend send failed");
      throw err;
    }
  }
  // Dev fallback: no email service configured — log the code so the user can
  // complete the signup flow without configuring email yet.
  logger.warn(
    { to, code, hint: "set SMTP_HOST/SMTP_USER/SMTP_PASS/EMAIL_FROM (Gmail App Password works) or RESEND_API_KEY/EMAIL_FROM" },
    "[NO EMAIL CONFIG] Verification code logged instead of sent",
  );
}
