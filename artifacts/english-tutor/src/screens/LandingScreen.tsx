import { useEffect, useState } from "react";
import "../landing.css";
import { LogoIcon } from "../components/LogoIcon";
import { FeedbackModal } from "../components/FeedbackModal";

const APP_URL = "https://chat.coachaira.tech";

const PATH_META: Record<string, { title: string; description: string }> = {
  "/": {
    title: "Coach Aira · AI English Speaking Coach for Daily Practice",
    description: "Practice speaking English daily with Coach Aira — an AI voice coach for people who know English but freeze when they speak. Free, no grammar drills.",
  },
  "/how-it-works": {
    title: "How It Works · Daily English Speaking Practice with Coach Aira",
    description: "How Coach Aira works: daily voice conversations with an AI coach, in-the-moment corrections, and session-to-session progress tracking. 10 minutes a day.",
  },
  "/why-aira": {
    title: "Why Coach Aira · The Speaking-Only English Practice App",
    description: "Duolingo teaches English. Coach Aira makes you speak it. See why a speaking-only AI coach beats grammar apps for real-world English fluency.",
  },
  "/faq": {
    title: "FAQ · Coach Aira AI English Speaking Coach",
    description: "Common questions about Coach Aira — how it differs from Duolingo and ChatGPT, accent support, time to fluency, and whether it's free.",
  },
  "/privacy": {
    title: "Privacy Policy · Coach Aira",
    description: "Coach Aira privacy policy — how we handle your data, voice sessions, and personal information.",
  },
  "/terms": {
    title: "Terms of Service · Coach Aira",
    description: "Coach Aira terms of service — usage guidelines, account rules, and service limitations.",
  },
};

let lastTrackedPath: string | null = null;

function applyMeta(path: string, trackPageview = true) {
  const meta = PATH_META[path] || PATH_META["/"];
  document.title = meta.title;

  let descTag = document.querySelector('meta[name="description"]');
  if (!descTag) {
    descTag = document.createElement("meta");
    descTag.setAttribute("name", "description");
    document.head.appendChild(descTag);
  }
  descTag.setAttribute("content", meta.description);

  // Self-canonical per path so Google can distinguish section pages
  const canonicalUrl = `https://coachaira.tech${path === "/" ? "/" : path}`;
  let canonicalTag = document.querySelector('link[rel="canonical"]');
  if (!canonicalTag) {
    canonicalTag = document.createElement("link");
    canonicalTag.setAttribute("rel", "canonical");
    document.head.appendChild(canonicalTag);
  }
  canonicalTag.setAttribute("href", canonicalUrl);

  // Mirror Open Graph title/description/url so social shares match the path
  const ogTitle = document.querySelector('meta[property="og:title"]');
  if (ogTitle) ogTitle.setAttribute("content", meta.title);
  const ogDesc = document.querySelector('meta[property="og:description"]');
  if (ogDesc) ogDesc.setAttribute("content", meta.description);
  const ogUrl = document.querySelector('meta[property="og:url"]');
  if (ogUrl) ogUrl.setAttribute("content", canonicalUrl);
  const twTitle = document.querySelector('meta[name="twitter:title"]');
  if (twTitle) twTitle.setAttribute("content", meta.title);
  const twDesc = document.querySelector('meta[name="twitter:description"]');
  if (twDesc) twDesc.setAttribute("content", meta.description);

  // GA4 pageview for client-side section navigation. Skip the initial render
  // (gtag config fires its own first pageview) and dedupe consecutive fires
  // for the same path.
  if (trackPageview && lastTrackedPath !== null && lastTrackedPath !== path) {
    const gtag = (window as unknown as { gtag?: (...args: unknown[]) => void }).gtag;
    if (typeof gtag === "function") {
      gtag("event", "page_view", {
        page_title: meta.title,
        page_location: canonicalUrl,
        page_path: path,
      });
    }
  }
  lastTrackedPath = path;
}

function handleNavClick(e: React.MouseEvent<HTMLAnchorElement>, path: string, id: string) {
  e.preventDefault();
  history.pushState(null, "", path);
  applyMeta(path);
  if (id) {
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth" });
  } else {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

function NavBar({ onTryNow }: { onTryNow: () => void }) {
  return (
    <nav className="nav">
      <div className="wrap nav-inner">
        <a href="/" className="brand" onClick={e => handleNavClick(e, "/", "")}>
          <LogoIcon size={32} withBackground />
          <span>Coach Aira</span>
        </a>
        <div className="nav-links">
          <a href="/how-it-works" onClick={e => handleNavClick(e, "/how-it-works", "how")}>How it works</a>
          <a href="/why-aira" onClick={e => handleNavClick(e, "/why-aira", "different")}>Why Aira</a>
          <a href="/blog">Blog</a>
          <a href="/faq" onClick={e => handleNavClick(e, "/faq", "faq")}>FAQ</a>
        </div>
        <button onClick={onTryNow} className="nav-cta">Start practicing</button>
      </div>
    </nav>
  );
}

function Hero({ onTryNow }: { onTryNow: () => void }) {
  return (
    <section id="hero-section" className="hero">
      <div className="hero-bg-blob"></div>
      <div className="wrap hero-grid">
        <div>
          <span className="eyebrow"><span className="dot"></span>Free · Voice-only · No grammar lessons</span>
          <h1 className="hero-title">You know English.<br/>Now practice <em>speaking</em> it.</h1>
          <p className="hero-lede">
            You studied English for years. You can read it, write it, pass any exam in it.
            But the moment you have to speak it — your mind goes blank, your words disappear,
            and you go silent. Aira gives you daily voice conversations, real scenarios, and
            a coach that remembers you — so the freeze becomes a memory.
          </p>
          <div className="hero-cta-row">
            <button onClick={onTryNow} className="btn-primary">
              Start practicing free
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M3 7H11M11 7L7 3M11 7L7 11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>
            </button>
            <a href="/how-it-works" className="btn-secondary" onClick={e => handleNavClick(e, "/how-it-works", "how")}>
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 2L10 6L3 10V2Z" fill="currentColor"/></svg>
              How it works
            </a>
          </div>
          <div className="hero-trust-row">
            <span className="trust-chip">
              <svg width="13" height="13" viewBox="0 0 13 13" fill="none"><path d="M6.5 1.5a5 5 0 1 0 4.33 2.5H6.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/><path d="M9 1.5L6.5 5H11.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
              Sign in with Google
            </span>
            <span className="trust-arrow">→</span>
            <span className="trust-chip">
              <svg width="13" height="13" viewBox="0 0 13 13" fill="none"><path d="M7.5 1.5L4 7h5l-3.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
              Speaking in 60 seconds
            </span>
            <span className="trust-sep">·</span>
            <span className="trust-chip">
              <svg width="13" height="13" viewBox="0 0 13 13" fill="none"><path d="M2 6.5l3 3 6-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
              No card
            </span>
            <span className="trust-sep">·</span>
            <span className="trust-chip trust-free">Free</span>
          </div>
          <div className="hero-stat-row">
            <div className="hero-stat-box">
              <span className="hstat-stars">★★★★★</span>
              <span className="hstat-label">Built for people who freeze</span>
            </div>
            <div className="hero-stat-box">
              <svg width="15" height="15" viewBox="0 0 15 15" fill="none"><circle cx="5.5" cy="4.5" r="2" stroke="currentColor" strokeWidth="1.5"/><circle cx="10" cy="4.5" r="1.7" stroke="currentColor" strokeWidth="1.4" opacity="0.6"/><path d="M1 13c0-2.5 2-4.5 4.5-4.5S10 10.5 10 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/><path d="M10 8.5c1.4 0 2.5 1.1 2.5 2.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.6"/></svg>
              <span className="hstat-num">100+</span>
              <span className="hstat-label">learners this week</span>
            </div>
          </div>
        </div>

        <div className="hero-visual">
          <div className="float-card float-tl">
            <div className="ic">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M8 1V15M1 8H15" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
            </div>
            <div>
              <div className="label">Speaking fluency</div>
              <div className="value">grows with every session</div>
            </div>
          </div>

          <img
            src="/app-screenshot.png"
            alt="Coach Aira English speaking practice app — voice conversation interface"
            className="hero-app-img"
          />

          <div className="float-card float-br">
            <div className="ic" style={{background: "#0F0D0B"}}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M3 8l3 3 7-7" stroke="#E0A04A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </div>
            <div>
              <div className="label">Today's win</div>
              <div className="value">Spoke for 10 minutes straight</div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function SocialStrip() {
  return (
    <div className="social-strip">
      <div className="wrap">
        <div className="soc-chips">
          <div className="soc-chip">
            <div className="soc-chip-icon">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M9 2a2.5 2.5 0 0 1 2.5 2.5v3a2.5 2.5 0 0 1-5 0v-3A2.5 2.5 0 0 1 9 2z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"/><path d="M5 9.5a4 4 0 0 0 8 0M9 13.5V16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/></svg>
            </div>
            <div className="soc-chip-text">
              <strong>Speaking-only</strong>
              <span>No grammar drills</span>
            </div>
          </div>
          <span className="soc-arrow">→</span>
          <div className="soc-chip">
            <div className="soc-chip-icon">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><rect x="2" y="5" width="14" height="10" rx="2" stroke="currentColor" strokeWidth="1.6"/><path d="M6 5V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v1" stroke="currentColor" strokeWidth="1.6"/><path d="M6 10h6M6 13h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
            </div>
            <div className="soc-chip-text">
              <strong>Real scenarios</strong>
              <span>Casual · Interviews · IELTS</span>
            </div>
          </div>
          <span className="soc-arrow">→</span>
          <div className="soc-chip">
            <div className="soc-chip-icon">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M2 14l4-4 3 2.5 3-5 4-4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </div>
            <div className="soc-chip-text">
              <strong>Daily reps</strong>
              <span>Real-life results</span>
            </div>
          </div>
          <span className="soc-arrow">→</span>
          <div className="soc-chip soc-chip-accent">
            <div className="soc-chip-icon">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M9 2l1.8 3.6L15 6.4l-3 2.9.7 4.1L9 11.5l-3.7 1.9.7-4.1L3 6.4l4.2-.8L9 2z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" fill="rgba(248,244,236,0.15)"/></svg>
            </div>
            <div className="soc-chip-text">
              <strong>Built for speakers who freeze</strong>
              <span>★★★★★ · Free to start</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Mission() {
  return (
    <section className="tight">
      <div className="wrap">
        <div className="mission-block">
          <span className="sec-eyebrow" style={{color: "#E0A04A"}}>Why we built this</span>
          <p className="quote" style={{marginTop: 18}}>
            I studied English for <span className="strong">twelve years</span>.<br/>
            I knew the grammar. I knew the vocabulary.<br/>
            But the moment someone asked me to speak? I <span className="accent">froze. Every single time.</span><br/><br/>
            Millions of people carry this same silence — not because they don't know English, but because they've never had a safe place to <span className="strong">practice speaking it</span>.<br/>
            So I built that place — for every learner in Africa, South-East Asia, Latin America, and everywhere the freeze lives.
          </p>
          <div className="mission-attrib">
            <div>
              <div className="who">Supreme</div>
              <div className="role">Founder · 2026</div>
            </div>
            <div className="principles">
              <span>· Speaking, not studying</span>
              <span>· Reps, not streaks</span>
              <span>· Confidence first</span>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function HowItWorks() {
  return (
    <section id="how">
      <div className="wrap">
        <span className="sec-eyebrow">How it works</span>
        <h2 className="sec-title">Daily speaking practice. <em>Real fluency.</em></h2>
        <p className="sec-lede">Think of it like going to the gym — but for your speaking. Show up daily, get your reps in, and watch the freeze disappear over weeks. No grammar lessons. No flashcards. Just conversations.</p>

        <div className="steps">
          <div className="step">
            <span className="num">01 · Practice</span>
            <h3>Have a real conversation. Every day.</h3>
            <p>Open the app, tap once, and talk. Aira starts a real conversation — your day, your work, a job interview scenario — and you speak. That's the whole rep. 10 minutes a day is enough.</p>
            <div className="visual">
              <div style={{display: "flex", gap: 4, alignItems: "flex-end", height: 60}}>
                {[14, 28, 44, 36, 52, 38, 22, 30, 46, 58, 32, 18].map((h, i) => (
                  <div key={i} style={{width: 5, height: h, background: i % 2 ? "#C2532A" : "#0F0D0B", borderRadius: 3}} />
                ))}
              </div>
            </div>
          </div>
          <div className="step">
            <span className="num">02 · Correct</span>
            <h3>Mistakes corrected in the moment. No shame.</h3>
            <p>When you stumble, Aira doesn't stop and lecture. She rephrases naturally and keeps the conversation going — the way a good friend corrects you. You retry, you move on, you improve.</p>
            <div className="visual">
              <svg width="80" height="80" viewBox="0 0 80 80" fill="none">
                <circle cx="40" cy="40" r="6" fill="#C2532A"/>
                <circle cx="40" cy="40" r="14" stroke="#C2532A" strokeWidth="1.5" opacity="0.5"/>
                <circle cx="40" cy="40" r="24" stroke="#C2532A" strokeWidth="1.5" opacity="0.3"/>
                <circle cx="40" cy="40" r="34" stroke="#C2532A" strokeWidth="1.5" opacity="0.15"/>
              </svg>
            </div>
          </div>
          <div className="step">
            <span className="num">03 · Progress</span>
            <h3>Every session builds on the last.</h3>
            <p>After each conversation, Aira writes a private coaching note: what you struggled with, what you improved. The next session picks up from exactly where you left off. You feel it getting easier.</p>
            <div className="visual">
              <div style={{display: "flex", gap: 6, alignItems: "center"}}>
                <div style={{width: 10, height: 10, borderRadius: "50%", background: "#0F0D0B"}}/>
                <div style={{width: 24, height: 1, background: "#7A6E5E"}}/>
                <div style={{width: 14, height: 14, borderRadius: "50%", background: "#C2532A"}}/>
                <div style={{width: 24, height: 1, background: "#7A6E5E"}}/>
                <div style={{width: 18, height: 18, borderRadius: "50%", background: "#0F0D0B"}}/>
                <div style={{width: 24, height: 1, background: "#7A6E5E"}}/>
                <div style={{width: 22, height: 22, borderRadius: "50%", background: "#C2532A"}}/>
              </div>
            </div>
          </div>
        </div>

        <div className="loop">
          <div className="loop-step">
            <span className="lbl">During</span>
            <span className="ttl">Real-time conversation</span>
            <span className="desc">Aira responds in under a second — no awkward AI lag. Just talk.</span>
          </div>
          <span className="loop-arrow">→</span>
          <div className="loop-step">
            <span className="lbl">After</span>
            <span className="ttl">Coaching analysis</span>
            <span className="desc">Fluency, vocabulary, confidence, hesitation patterns — all measured silently.</span>
          </div>
          <span className="loop-arrow">→</span>
          <div className="loop-step">
            <span className="lbl">Next</span>
            <span className="ttl">Personalised session</span>
            <span className="desc">Your weak spots become the next session's gentle focus. You grow without noticing.</span>
          </div>
        </div>
      </div>
    </section>
  );
}

function Comparison() {
  return (
    <section id="different" style={{background: "var(--c-bone-2)"}}>
      <div className="wrap">
        <span className="sec-eyebrow">Why Aira is different</span>
        <h2 className="sec-title">Duolingo teaches English. <em>Aira makes you speak it.</em></h2>

        <div className="compare">
          <div className="compare-col them">
            <h4>Duolingo, ChatGPT Voice & language courses</h4>
            <ul>
              <li>Duolingo: you tap, translate, and match — but never open your mouth.</li>
              <li>ChatGPT Voice: great for general chat, but forgets you next session.</li>
              <li>Reading, writing, listening — skills you already have.</li>
              <li>Generic curriculum, the same for every user on earth.</li>
              <li>No coaching memory, no progress tracking, no level adaptation.</li>
            </ul>
          </div>
          <div className="compare-col us">
            <h4>Coach Aira</h4>
            <ul>
              <li>You speak. Aira speaks back. You get actual speaking reps.</li>
              <li>Aira remembers every session — your weak spots become next session's focus.</li>
              <li>Designed specifically for the gap: speaking and conversing in English.</li>
              <li>IELTS-calibrated scoring: Fluency, Vocabulary, Grammar, Confidence.</li>
              <li>After 10 sessions, you stop freezing. That's the whole point.</li>
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

function VoiceDemo() {
  return (
    <section id="demo">
      <div className="wrap">
        <span className="sec-eyebrow">How it feels</span>
        <h2 className="sec-title">A conversation. Not a <em>lesson</em>.</h2>
        <p className="sec-lede">Aira knows the difference between "thinking" and "done speaking" — so she never interrupts when you're mid-thought. No robotic 3-second countdown. She waits for you, naturally, the way a real conversation partner would.</p>

        <div className="voice-demo">
          <div>
            <span className="label">Live · barge-in supported</span>
            <h3>Pause to think. Speak when ready. Aira holds the space — patient, never awkward.</h3>
            <p>Practicing a job interview? Casual small talk? IELTS speaking test? Switch scenarios anytime. Every conversation is a training rep for the real thing.</p>
          </div>
          <div className="demo-visual">
            <div className="demo-orb"></div>
            <div className="demo-bars">
              {Array.from({length: 7}).map((_, i) => (
                <i key={i} style={{animationDelay: `${i * 0.1}s`}}/>
              ))}
            </div>
            <div className="demo-status"><span className="pdot"></span>Listening · waiting for your turn</div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Progress() {
  return (
    <section style={{background: "var(--c-bone-2)"}}>
      <div className="wrap">
        <span className="sec-eyebrow">Track your training</span>
        <h2 className="sec-title">Watch yourself <em>get better</em>. Session by session.</h2>

        <div className="progress-grid">
          <div className="progress-card">
            <div className="head">
              <span className="day">Your dashboard</span>
              <span className="lvl">Intermediate</span>
            </div>
            <div className="progress-row"><span className="pname">Fluency</span><div className="ptrack"><div className="pfill" style={{width: "72%"}}/></div><span className="pval">7.2</span></div>
            <div className="progress-row"><span className="pname">Vocabulary</span><div className="ptrack"><div className="pfill" style={{width: "58%"}}/></div><span className="pval">5.8</span></div>
            <div className="progress-row"><span className="pname">Grammar</span><div className="ptrack"><div className="pfill" style={{width: "66%"}}/></div><span className="pval">6.6</span></div>
            <div className="progress-row"><span className="pname">Confidence</span><div className="ptrack"><div className="pfill" style={{width: "81%"}}/></div><span className="pval">8.1</span></div>
          </div>

          <div className="progress-list">
            <div className="item">
              <div className="pic"><svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M3 9l3 3 9-9" stroke="#C2532A" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg></div>
              <div>
                <h4>Measure what actually matters</h4>
                <p>Fluency, vocabulary range, confidence, speaking rhythm — all tracked silently from your real conversations. Not a grammar quiz. Not an MCQ.</p>
              </div>
            </div>
            <div className="item">
              <div className="pic"><svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M9 2v14M2 9h14" stroke="#C2532A" strokeWidth="2" strokeLinecap="round"/></svg></div>
              <div>
                <h4>Words you'll actually say out loud</h4>
                <p>Aira introduces one connector or phrase per session — the kind that makes you sound natural in real life, not like a textbook.</p>
              </div>
            </div>
            <div className="item">
              <div className="pic"><svg width="18" height="18" viewBox="0 0 18 18" fill="none"><circle cx="9" cy="9" r="7" stroke="#C2532A" strokeWidth="2"/><path d="M9 5v4l3 2" stroke="#C2532A" strokeWidth="2" strokeLinecap="round"/></svg></div>
              <div>
                <h4>The metric that tells the truth</h4>
                <p>Average session length. It grows as you get comfortable. That's when you know — you're not doing reps anymore. You're just talking.</p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function Testimonials() {
  return (
    <section>
      <div className="wrap">
        <span className="sec-eyebrow">Early users</span>
        <h2 className="sec-title">People who used to <em>go silent</em> in English.</h2>

        <div className="test-grid">
          <div className="test">
            <div className="stars">★★★★★</div>
            <div className="quote">"I studied English for 10 years. I could read, write, pass any exam — but speaking felt impossible. After two weeks on Aira, I gave a presentation at work. <span className="em">In English. Without freezing.</span>"</div>
            <div className="who"><div className="av">PS</div><div><div className="nm">Pratiksha S.</div><div className="meta">Software engineer</div></div></div>
          </div>
          <div className="test">
            <div className="stars">★★★★★</div>
            <div className="quote">"I used to rehearse for an hour before every meeting with my American boss. Now I just <span className="em">talk</span>. Aira gave me reps I couldn't get anywhere else — no app was doing this."</div>
            <div className="who"><div className="av">RK</div><div><div className="nm">Rohan K.</div><div className="meta">Product manager</div></div></div>
          </div>
          <div className="test">
            <div className="stars">★★★★★</div>
            <div className="quote">"Duolingo gave me a 300-day streak and I still froze in interviews. <span className="em">10 sessions with Aira</span> and I cleared my first English interview. This is a completely different thing."</div>
            <div className="who"><div className="av">AK</div><div><div className="nm">Ankit K.</div><div className="meta">Software developer</div></div></div>
          </div>
        </div>
      </div>
    </section>
  );
}

function FAQ() {
  return (
    <section id="faq">
      <div className="wrap">
        <span className="sec-eyebrow">FAQ</span>
        <h2 className="sec-title">Questions <em>everyone asks</em>.</h2>
        <div className="faq">
          <details open>
            <summary>How is this different from Duolingo or other English apps?</summary>
            <div className="ans">Duolingo and other apps teach you English — grammar rules, vocabulary lists, reading, writing. Aira does something completely different: it makes you practice <em>speaking</em> English. That's the one skill all those apps ignore. If you already know English but freeze when you have to speak it, that's exactly what Aira fixes.</div>
          </details>
          <details>
            <summary>I already know English grammar. Will this help me?</summary>
            <div className="ans">That's exactly who Aira is built for. Grammar knowledge and speaking fluency are different skills. Millions of people can pass an English exam but freeze in a real conversation. Aira gives you speaking reps — the only way to fix that gap.</div>
          </details>
          <details>
            <summary>How long until I notice a difference?</summary>
            <div className="ans">Most users feel a shift around session 8–10 — usually two weeks of short daily conversations. Real-world fluency in meetings or interviews shows up around week 4. The key is consistency — even 10 minutes a day compounds fast.</div>
          </details>
          <details>
            <summary>Does it work with my accent?</summary>
            <div className="ans">Yes. Aira is tuned for real-world English speakers from any background. You don't need to sound American. You need to sound like yourself, but more fluent.</div>
          </details>
          <details>
            <summary>How is this different from ChatGPT voice?</summary>
            <div className="ans">ChatGPT is a generalist. Aira is a speaking coach — she remembers every session, tracks your fluency over time, and shapes each conversation around your specific weak spots. ChatGPT forgets you. Aira grows with you.</div>
          </details>
          <details>
            <summary>Is it free?</summary>
            <div className="ans">Completely free right now. Sign in with Google and start your first practice session in under a minute. No card, no trial, no catch.</div>
          </details>
        </div>
      </div>
    </section>
  );
}

function LegalPage({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="landing-root">
      <nav className="nav">
        <div className="wrap" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <a href="/" className="brand"><LogoIcon size={28} withBackground /><span>Coach Aira</span></a>
          <a href={APP_URL} className="btn-primary" style={{ fontSize: 14, padding: "8px 20px" }}>Start practicing</a>
        </div>
      </nav>
      <section style={{ paddingTop: 120, paddingBottom: 80 }}>
        <div className="wrap" style={{ maxWidth: 720 }}>
          <h1 className="sec-title" style={{ marginBottom: 8 }}>{title}</h1>
          <p style={{ color: "var(--c-ink-soft)", fontSize: 14, marginBottom: 40 }}>Last updated: May 7, 2026</p>
          <div style={{ fontFamily: "'Instrument Serif', serif", fontSize: 17, lineHeight: 1.65, color: "var(--c-ink-soft)" }}>
            {children}
          </div>
        </div>
      </section>
    </div>
  );
}

function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy">
      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>1. What We Collect</h3>
      <p>When you sign in with Google, we receive your <strong>name</strong>, <strong>email address</strong>, and <strong>profile picture</strong>. We use this to create your account and personalize your experience.</p>
      <p>During speaking sessions, we process your <strong>voice audio in real-time</strong> to enable the AI conversation. We do <strong>not</strong> record or store your voice audio. Audio is streamed to Google's Gemini API for real-time processing and is not retained after the session ends.</p>
      <p>We store:</p>
      <ul style={{ paddingLeft: 24, margin: "12px 0" }}>
        <li>Your account information (name, email, profile picture from Google)</li>
        <li>Session metadata (duration, number of sessions, timestamps)</li>
        <li>AI-generated session summaries (text analysis of your speaking patterns)</li>
        <li>Assessment scores (fluency, vocabulary, grammar, confidence)</li>
        <li>Personal facts you share during conversations (name, job, goals — used to personalize future sessions)</li>
        <li>Grammar corrections logged during sessions</li>
        <li>Device diagnostics (browser type, connection quality — no personal data)</li>
      </ul>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>2. How We Use Your Data</h3>
      <p>Your data is used exclusively to:</p>
      <ul style={{ paddingLeft: 24, margin: "12px 0" }}>
        <li>Run your speaking practice sessions</li>
        <li>Track your progress across sessions (fluency scores, streaks, improvement areas)</li>
        <li>Personalize AI coaching to your level and goals</li>
        <li>Improve the platform (aggregated, anonymized usage patterns)</li>
      </ul>
      <p>We do <strong>not</strong> sell, share, or monetize your personal data. We do <strong>not</strong> use your data to train AI models.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>3. Third-Party Services</h3>
      <p>We use the following third-party services:</p>
      <ul style={{ paddingLeft: 24, margin: "12px 0" }}>
        <li><strong>Google Cloud (Gemini API)</strong> — processes voice audio during sessions. Subject to <a href="https://cloud.google.com/terms/cloud-privacy-notice" style={{ color: "var(--c-terracotta)" }}>Google Cloud's privacy notice</a>.</li>
        <li><strong>Google Sign-In</strong> — authentication. Subject to <a href="https://policies.google.com/privacy" style={{ color: "var(--c-terracotta)" }}>Google's privacy policy</a>.</li>
        <li><strong>Supabase (PostgreSQL)</strong> — database hosting for your account and session data.</li>
        <li><strong>Google Analytics</strong> — anonymous usage analytics (page views, session counts). You can opt out via browser settings or extensions.</li>
      </ul>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>4. Data Retention</h3>
      <p>Your account data and session history are retained as long as your account is active. Voice audio is <strong>never stored</strong> — it is processed in real-time and discarded immediately.</p>
      <p>If you want your data deleted, email <a href="mailto:hello@coachaira.tech" style={{ color: "var(--c-terracotta)" }}>hello@coachaira.tech</a> and we will delete your account and all associated data within 30 days.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>5. Cookies</h3>
      <p>We use essential cookies for authentication (JWT session token) and preference storage (theme, calibration settings). Google Analytics sets its own cookies for anonymous usage tracking. We do not use advertising or tracking cookies.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>6. Children</h3>
      <p>Coach Aira is not directed at children under 13. We do not knowingly collect data from children under 13. If you believe a child has provided us data, contact us and we will delete it.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>7. Changes</h3>
      <p>We may update this policy. Changes will be posted on this page with an updated date. Continued use of Coach Aira after changes constitutes acceptance.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>8. Contact</h3>
      <p>Questions about privacy? Email <a href="mailto:hello@coachaira.tech" style={{ color: "var(--c-terracotta)" }}>hello@coachaira.tech</a>.</p>
    </LegalPage>
  );
}

function TermsPage() {
  return (
    <LegalPage title="Terms of Service">
      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>1. Acceptance</h3>
      <p>By using Coach Aira ("the Service"), you agree to these terms. If you don't agree, don't use the Service.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>2. What Coach Aira Is</h3>
      <p>Coach Aira is an AI-powered English speaking practice platform. It provides conversational practice with an AI coach to help improve spoken English fluency. It is <strong>not</strong> a certified language school, accredited testing service, or substitute for professional language instruction.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>3. Your Account</h3>
      <p>You sign in using Google. You are responsible for your account activity. One account per person. Do not share your account or use someone else's. We may suspend accounts that show abuse patterns (automated scripts, excessive connections, or attempts to circumvent usage limits).</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>4. Usage Limits</h3>
      <p>Free accounts have daily usage limits:</p>
      <ul style={{ paddingLeft: 24, margin: "12px 0" }}>
        <li>Up to 4 speaking sessions per day</li>
        <li>Up to 1 hour of total practice time per day</li>
        <li>Each session is up to 9 minutes</li>
        <li>One active session at a time</li>
      </ul>
      <p>These limits exist to keep the service free and fair for everyone. We may adjust limits as needed.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>5. Acceptable Use</h3>
      <p>You agree not to:</p>
      <ul style={{ paddingLeft: 24, margin: "12px 0" }}>
        <li>Use automated tools, bots, or scripts to interact with the Service</li>
        <li>Attempt to reverse-engineer, extract, or copy the AI's system prompts or behavior</li>
        <li>Use the Service for any purpose other than English speaking practice</li>
        <li>Harass, abuse, or attempt to manipulate the AI into generating harmful content</li>
        <li>Circumvent usage limits or abuse the free tier</li>
      </ul>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>6. AI Limitations</h3>
      <p>Coach Aira uses AI (Google Gemini) to power conversations. AI is not perfect:</p>
      <ul style={{ paddingLeft: 24, margin: "12px 0" }}>
        <li>Grammar corrections may occasionally be wrong</li>
        <li>Assessment scores are AI-estimated, not certified IELTS/TOEFL scores</li>
        <li>The AI may misunderstand accented speech or unclear audio</li>
        <li>Session quality depends on your microphone, internet connection, and environment</li>
      </ul>
      <p>We continuously improve accuracy but cannot guarantee error-free coaching.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>7. Availability</h3>
      <p>We aim to keep Coach Aira available 24/7, but we don't guarantee uninterrupted service. We may have downtime for maintenance, updates, or due to third-party service issues (Google Cloud, Supabase). The Service is provided "as is" without warranty.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>8. Intellectual Property</h3>
      <p>Coach Aira's brand, design, prompts, and code are our property. Your session data and personal information belong to you (see our <a href="/privacy" style={{ color: "var(--c-terracotta)" }}>Privacy Policy</a>).</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>9. Termination</h3>
      <p>You can stop using Coach Aira at any time. We may suspend or terminate accounts that violate these terms. To delete your account and data, email <a href="mailto:hello@coachaira.tech" style={{ color: "var(--c-terracotta)" }}>hello@coachaira.tech</a>.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>10. Changes</h3>
      <p>We may update these terms. Changes will be posted on this page. Continued use after changes constitutes acceptance.</p>

      <h3 style={{ fontFamily: "'Bricolage Grotesque', sans-serif", fontSize: 20, color: "var(--c-ink)", marginTop: 32, marginBottom: 12 }}>11. Contact</h3>
      <p>Questions? Email <a href="mailto:hello@coachaira.tech" style={{ color: "var(--c-terracotta)" }}>hello@coachaira.tech</a>.</p>
    </LegalPage>
  );
}

function FinalCTA({ onTryNow, onFeedback }: { onTryNow: () => void; onFeedback: () => void }) {
  return (
    <section id="cta" className="tight">
      <div className="wrap">
        <div className="cta-final">
          <h2>Stop studying English.<br/><em>Start speaking it.</em></h2>
          <p>Daily practice, real conversations, zero judgment. Sign in with Google and have your first speaking session in under a minute — free, no card needed.</p>
          <div className="cta-row-final">
            <button onClick={onTryNow} className="btn-primary">Start practicing free</button>
            <button onClick={onFeedback} className="btn-ghost">Send feedback</button>
          </div>
          <div className="badges">
            <span>Browser-based</span>
            <span>·</span>
            <span>No download</span>
            <span>·</span>
            <span>Works on mobile</span>
          </div>
        </div>
      </div>
    </section>
  );
}

function Footer({ onFeedback }: { onFeedback: () => void }) {
  return (
    <footer>
      <div className="wrap">
        <div className="foot-grid">
          <div>
            <a href="/" className="brand" onClick={e => handleNavClick(e, "/", "")}><LogoIcon size={32} withBackground /><span>Coach Aira</span></a>
            <p className="desc">Daily English speaking practice for people who already know English — but freeze when they have to use it.</p>
          </div>
          <div className="foot-col">
            <h5>Product</h5>
            <a href="/how-it-works" onClick={e => handleNavClick(e, "/how-it-works", "how")}>How it works</a>
            <a href="/why-aira" onClick={e => handleNavClick(e, "/why-aira", "different")}>Why Aira</a>
            <a href="/blog">Blog</a>
            <a href="/faq" onClick={e => handleNavClick(e, "/faq", "faq")}>FAQ</a>
            <a href={APP_URL}>Start practicing</a>
          </div>
          <div className="foot-col">
            <h5>Connect</h5>
            <button onClick={onFeedback} style={{display: "block", background: "none", border: "none", padding: 0, margin: "0 0 10px", color: "#0F0D0B", fontSize: 14, fontFamily: "inherit", cursor: "pointer", textAlign: "left"}}>Send feedback</button>
            <a href="mailto:hello@coachaira.tech">hello@coachaira.tech</a>
          </div>
          <div className="foot-col">
            <h5>Legal</h5>
            <a href="/privacy">Privacy</a>
            <a href="/terms">Terms</a>
          </div>
        </div>
        <div className="foot-bottom">
          <span>© 2026 Coach Aira</span>
          <span>SPEAK.PRACTICE.IMPROVE.</span>
        </div>
      </div>
    </footer>
  );
}

export function LandingScreen() {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";

  if (path === "/privacy") {
    applyMeta("/privacy", false);
    return <PrivacyPage />;
  }
  if (path === "/terms") {
    applyMeta("/terms", false);
    return <TermsPage />;
  }

  return <LandingScrollPage />;
}

function V1Banner({ onFeedback }: { onFeedback: () => void }) {
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem("v1_banner_dismissed") === "1");
  if (dismissed) return null;
  return (
    <div style={{
      position: "fixed", bottom: 0, left: 0, right: 0, zIndex: 999,
      background: "var(--c-coffee, #0F0D0B)", color: "#F5F0EB", padding: "16px 20px",
      display: "flex", alignItems: "center", justifyContent: "center", gap: 16, flexWrap: "wrap",
      fontSize: 14, lineHeight: 1.5, boxShadow: "0 -2px 12px rgba(0,0,0,0.15)",
    }}>
      <span style={{ maxWidth: 600, textAlign: "center" }}>
        <strong>You're seeing V1.</strong> Expect a few rough edges — we're building fast and your feedback shapes what comes next.
      </span>
      <button onClick={onFeedback} style={{
        background: "#C2532A", color: "#fff", border: "none", borderRadius: 8,
        padding: "8px 18px", fontSize: 13, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap",
      }}>
        Share feedback
      </button>
      <button onClick={() => { setDismissed(true); sessionStorage.setItem("v1_banner_dismissed", "1"); }} style={{
        background: "none", border: "none", color: "#9A8E80", cursor: "pointer", fontSize: 18, padding: "0 4px", lineHeight: 1,
      }} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}

function LandingScrollPage() {
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const goToApp = () => {
    const gtag = (window as unknown as { gtag?: (...args: unknown[]) => void }).gtag;
    if (typeof gtag === "function") {
      gtag("event", "cta_click", {
        event_category: "conversion",
        event_label: "start_practicing",
        transport_type: "beacon",
      });
    }
    window.location.href = APP_URL;
  };

  // On mount: apply meta for current path; scroll to section if matched
  useEffect(() => {
    const path = window.location.pathname.replace(/\/+$/, "") || "/";
    applyMeta(path);
    const map: Record<string, string> = {
      "/how-it-works": "how",
      "/why-aira": "different",
      "/faq": "faq",
    };
    const id = map[path];
    if (id) document.getElementById(id)?.scrollIntoView({ behavior: "auto" });
  }, []);

  // Update URL path + page meta as sections scroll into view
  useEffect(() => {
    const sections = [
      { id: "hero-section", path: "/" },
      { id: "how", path: "/how-it-works" },
      { id: "different", path: "/why-aira" },
      { id: "faq", path: "/faq" },
    ];
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const s = sections.find(x => x.id === entry.target.id);
            if (s && window.location.pathname !== s.path) {
              history.replaceState(null, "", s.path);
              applyMeta(s.path);
            }
          }
        }
      },
      { threshold: 0.4 }
    );
    sections.forEach(s => {
      const el = document.getElementById(s.id);
      if (el) observer.observe(el);
    });
    return () => observer.disconnect();
  }, []);

  return (
    <div className="landing-root">
      <NavBar onTryNow={goToApp} />
      <Hero onTryNow={goToApp} />
      <SocialStrip />
      <Mission />
      <HowItWorks />
      <Comparison />
      <VoiceDemo />
      <Progress />
      <Testimonials />
      <FAQ />
      <FinalCTA onTryNow={goToApp} onFeedback={() => setFeedbackOpen(true)} />
      <Footer onFeedback={() => setFeedbackOpen(true)} />

      <button onClick={() => setFeedbackOpen(true)} className="feedback-fab" aria-label="Send feedback">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2 3h12v8H8.5L5 14v-3H2V3z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" fill="none"/></svg>
        Feedback
      </button>

      <V1Banner onFeedback={() => setFeedbackOpen(true)} />
      {feedbackOpen && <FeedbackModal onClose={() => setFeedbackOpen(false)} />}
    </div>
  );
}
