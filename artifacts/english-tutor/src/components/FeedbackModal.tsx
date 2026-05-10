import { useState, type FormEvent } from "react";
import { getApiBase } from "../lib/api";
import "../feedback.css";

interface FeedbackModalProps {
  onClose: () => void;
}

export function FeedbackModal({ onClose }: FeedbackModalProps) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!message.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`${getApiBase()}/api/feedback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), email: email.trim(), message: message.trim() }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send feedback");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="feedback-overlay" onClick={onClose}>
      <div className="feedback-modal" onClick={(e) => e.stopPropagation()}>
        {submitted ? (
          <>
            <h3>Thank you</h3>
            <p className="sub">Your feedback landed safely. We read every one.</p>
            <div className="actions">
              <button onClick={onClose} className="btn-submit" type="button">Close</button>
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            <h3>Send feedback</h3>
            <p className="sub">What would make Aira better for you? Bugs, ideas, anything.</p>

            <label htmlFor="fb-name">Name (optional)</label>
            <input id="fb-name" type="text" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />

            <label htmlFor="fb-email">Email (optional)</label>
            <input id="fb-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} />

            <label htmlFor="fb-message">Your message *</label>
            <textarea id="fb-message" value={message} onChange={(e) => setMessage(e.target.value)} required maxLength={2000} placeholder="Tell us what you think…" />

            {error && <p className="success" style={{color: "#9A4515"}}>{error}</p>}

            <div className="actions">
              <button type="button" onClick={onClose} className="btn-cancel">Cancel</button>
              <button type="submit" className="btn-submit" disabled={submitting || !message.trim()}>
                {submitting ? "Sending…" : "Send"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
