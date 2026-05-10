import { useState } from "react";
import { FeedbackModal } from "./FeedbackModal";

export function FeedbackFab() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className="feedback-fab"
        aria-label="Send feedback"
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
          <path d="M2 3h12v8H8.5L5 14v-3H2V3z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" fill="none" />
        </svg>
        Feedback
      </button>
      {open && <FeedbackModal onClose={() => setOpen(false)} />}
    </>
  );
}
