#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import matter from "gray-matter";
import { marked } from "marked";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const POSTS_DIR = path.join(ROOT, "blog", "posts");
const DIST_BLOG = path.join(ROOT, "dist", "public", "blog");
const DIST_SITEMAP = path.join(ROOT, "dist", "public", "sitemap.xml");
const SITE = "https://coachaira.tech";
const APP = "https://chat.coachaira.tech";

const LOGO_SVG = `<svg width="32" height="32" viewBox="0 0 96 96" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="Coach Aira"><title>Coach Aira</title><defs><linearGradient id="bg-grad" x1="0" y1="0" x2="96" y2="96" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#1A1714"/><stop offset="100%" stop-color="#0F0D0B"/></linearGradient></defs><rect width="96" height="96" rx="20.7" fill="url(#bg-grad)"/><line x1="14" y1="62" x2="14" y2="78" stroke="#F2EBDD" stroke-width="6" stroke-linecap="round"/><line x1="26" y1="50" x2="26" y2="78" stroke="#F2EBDD" stroke-width="6" stroke-linecap="round"/><line x1="38" y1="32" x2="38" y2="78" stroke="#F2EBDD" stroke-width="6" stroke-linecap="round"/><line x1="38" y1="56" x2="58" y2="56" stroke="#F2EBDD" stroke-width="6" stroke-linecap="round"/><line x1="58" y1="32" x2="58" y2="78" stroke="#C2532A" stroke-width="6" stroke-linecap="round"/><line x1="70" y1="50" x2="70" y2="78" stroke="#C2532A" stroke-width="6" stroke-linecap="round"/><line x1="82" y1="62" x2="82" y2="78" stroke="#C2532A" stroke-width="6" stroke-linecap="round"/></svg>`;

function escHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function formatDate(dateStr) {
  const d = new Date(dateStr);
  return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

function navHtml() {
  return `<nav class="nav"><div class="wrap nav-inner">
  <a href="/" class="brand">${LOGO_SVG}<span>Coach Aira</span></a>
  <div class="nav-links">
    <a href="/how-it-works">How it works</a>
    <a href="/why-aira">Why Aira</a>
    <a href="/blog">Blog</a>
    <a href="/faq">FAQ</a>
  </div>
  <a href="${APP}" class="nav-cta">Start practicing</a>
</div></nav>`;
}

function footerHtml() {
  return `<footer><div class="wrap">
  <div class="foot-grid">
    <div>
      <a href="/" class="brand">${LOGO_SVG}<span>Coach Aira</span></a>
      <p class="desc">Daily English speaking practice for people who already know English — but freeze when they have to use it.</p>
    </div>
    <div class="foot-col">
      <h5>Product</h5>
      <a href="/how-it-works">How it works</a>
      <a href="/why-aira">Why Aira</a>
      <a href="/blog">Blog</a>
      <a href="/faq">FAQ</a>
      <a href="${APP}">Start practicing</a>
    </div>
    <div class="foot-col">
      <h5>Connect</h5>
      <a href="mailto:hello@coachaira.tech">hello@coachaira.tech</a>
    </div>
    <div class="foot-col">
      <h5>Legal</h5>
      <a href="/privacy">Privacy</a>
      <a href="/terms">Terms</a>
    </div>
  </div>
  <div class="foot-bottom">
    <span>&copy; ${new Date().getFullYear()} Coach Aira</span>
    <span>SPEAK.PRACTICE.IMPROVE.</span>
  </div>
</div></footer>`;
}

function headHtml({ title, description, canonical, ogType, image, date, author, jsonLd }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-T1FYLQYL12"></script>
  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){dataLayer.push(arguments);}
    gtag('js', new Date());
    gtag('config', 'G-T1FYLQYL12', { cookie_domain: '.coachaira.tech' });
  </script>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <meta name="theme-color" content="#F8F4EC" media="(prefers-color-scheme: light)"/>
  <meta name="theme-color" content="#0F0D0B" media="(prefers-color-scheme: dark)"/>
  <title>${escHtml(title)}</title>
  <meta name="description" content="${escHtml(description)}"/>
  <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1"/>
  <link rel="canonical" href="${canonical}"/>
  <meta property="og:type" content="${ogType}"/>
  <meta property="og:site_name" content="Coach Aira"/>
  <meta property="og:title" content="${escHtml(title)}"/>
  <meta property="og:description" content="${escHtml(description)}"/>
  <meta property="og:url" content="${canonical}"/>
  <meta property="og:image" content="${SITE}${image || "/opengraph.jpg"}"/>
  <meta property="og:locale" content="en_US"/>
  ${date ? `<meta property="article:published_time" content="${date instanceof Date ? date.toISOString() : date}"/>` : ""}
  ${author ? `<meta property="article:author" content="${escHtml(author)}"/>` : ""}
  <meta name="twitter:card" content="summary_large_image"/>
  <meta name="twitter:title" content="${escHtml(title)}"/>
  <meta name="twitter:description" content="${escHtml(description)}"/>
  <meta name="twitter:image" content="${SITE}${image || "/opengraph.jpg"}"/>
  <link rel="icon" type="image/svg+xml" href="/favicon.svg"/>
  <link rel="preconnect" href="https://fonts.googleapis.com"/>
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin/>
  <link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wdth,wght@12..96,75..100,300..800&family=Geist:wght@300;400;500;600;700;800&family=Geist+Mono:wght@400;500;600&family=Instrument+Serif:ital@0;1&display=swap" rel="stylesheet"/>
  <link rel="stylesheet" href="/blog/blog.css"/>
  ${jsonLd.map(j => `<script type="application/ld+json">${JSON.stringify(j)}</script>`).join("\n  ")}
</head>`;
}

function articleJsonLd(post) {
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: post.title,
    description: post.description,
    datePublished: post.date,
    author: { "@type": "Person", name: post.author || "Coach Aira", url: SITE + "/" },
    publisher: {
      "@type": "Organization",
      name: "Coach Aira",
      logo: { "@type": "ImageObject", url: SITE + "/favicon.svg" },
    },
    mainEntityOfPage: { "@type": "WebPage", "@id": `${SITE}/blog/${post.slug}` },
    image: SITE + (post.image || "/opengraph.jpg"),
  };
}

function faqJsonLd(faqItems) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqItems.map(item => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: { "@type": "Answer", text: item.a },
    })),
  };
}

function estimateReadingTime(html) {
  const text = html.replace(/<[^>]*>/g, "");
  const words = text.trim().split(/\s+/).length;
  return Math.max(1, Math.round(words / 250));
}

function renderPostPage(post, htmlContent) {
  const jsonLd = [articleJsonLd(post)];
  if (post.faq?.length) jsonLd.push(faqJsonLd(post.faq));
  const readMin = estimateReadingTime(htmlContent);

  return `${headHtml({
    title: `${post.title} · Coach Aira Blog`,
    description: post.description,
    canonical: `${SITE}/blog/${post.slug}`,
    ogType: "article",
    image: post.image,
    date: post.date,
    author: post.author,
    jsonLd,
  })}
<body>
  <div class="landing-root">
    ${navHtml()}
    <section style="padding-top:120px;padding-bottom:80px;">
      <div class="wrap" style="max-width:780px;">
        <a href="/blog" class="blog-back">&larr; All posts</a>
        <span class="sec-eyebrow">${formatDate(post.date)}</span>
        <h1 class="blog-title">${escHtml(post.title)}</h1>
        <p class="blog-byline">${readMin} min read · ${escHtml(post.author || "Coach Aira")}</p>
        <article class="blog-prose">
          ${htmlContent}
        </article>
      </div>
    </section>
    ${footerHtml()}
  </div>
</body>
</html>`;
}

function renderListingPage(posts) {
  const cards = posts.map(p => `
    <div class="blog-card">
      <span class="blog-card-date">${formatDate(p.date)}</span>
      <h2 class="blog-card-title"><a href="/blog/${p.slug}">${escHtml(p.title)}</a></h2>
      <p class="blog-card-desc">${escHtml(p.description)}</p>
    </div>`).join("");

  return `${headHtml({
    title: "Blog · Coach Aira",
    description: "Articles about English speaking practice, fluency building, and overcoming the fear of speaking. From Coach Aira.",
    canonical: `${SITE}/blog`,
    ogType: "website",
    jsonLd: [{
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: "Coach Aira Blog",
      description: "Articles about English speaking practice and fluency building.",
      url: `${SITE}/blog`,
    }],
  })}
<body>
  <div class="landing-root">
    ${navHtml()}
    <section style="padding-top:120px;padding-bottom:80px;">
      <div class="wrap" style="max-width:780px;">
        <span class="sec-eyebrow">Blog</span>
        <h1 class="blog-title">From <em>Coach Aira</em></h1>
        <p class="blog-description">Thoughts on speaking practice, fluency, and beating the fear of English.</p>
        <div class="blog-list">${cards}</div>
      </div>
    </section>
    ${footerHtml()}
  </div>
</body>
</html>`;
}

const BLOG_CSS = `/* Blog — design tokens + layout (mirrors landing.css) */
.landing-root {
  --c-coffee: #0F0D0B; --c-cocoa: #2B2521;
  --c-bone: #F8F4EC; --c-bone-2: #EFE7D6; --c-bone-3: #E5DAC4;
  --c-terracotta: #C2532A; --c-terracotta-deep: #9A4515;
  --c-honey: #E0A04A; --c-line: #DDD2BD;
  --c-mute: #7A6E5E; --c-ink-soft: #4A3F30;
  background: var(--c-bone); color: var(--c-coffee);
  font-family: 'Geist', system-ui, sans-serif;
  -webkit-font-smoothing: antialiased; min-height: 100vh;
}
.landing-root * { box-sizing: border-box; }
.landing-root ::selection { background: var(--c-terracotta); color: var(--c-bone); }
.landing-root a { color: inherit; text-decoration: none; }
.landing-root .wrap { max-width: 1240px; margin: 0 auto; padding: 0 32px; }
@media (max-width: 720px) { .landing-root .wrap { padding: 0 20px; } }

/* Nav */
.landing-root .nav {
  position: sticky; top: 0; z-index: 50;
  backdrop-filter: blur(14px);
  background: rgba(248, 244, 236, 0.72);
  border-bottom: 1px solid rgba(15, 13, 11, 0.06);
}
.landing-root .nav-inner { display: flex; align-items: center; justify-content: space-between; padding: 14px 0; }
.landing-root .brand { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 18px; letter-spacing: -0.02em; }
.landing-root .nav-links { display: flex; gap: 28px; align-items: center; font-size: 14px; color: var(--c-ink-soft); }
.landing-root .nav-links a:hover { color: var(--c-coffee); }
.landing-root .nav-cta {
  background: var(--c-coffee); color: var(--c-bone);
  padding: 10px 18px; border-radius: 999px; font-size: 14px; font-weight: 500;
  border: 1px solid var(--c-coffee); transition: transform .15s ease, background .15s ease;
  cursor: pointer; display: inline-block;
}
.landing-root .nav-cta:hover { transform: translateY(-1px); background: var(--c-terracotta); border-color: var(--c-terracotta); }
@media (max-width: 720px) { .landing-root .nav-links { display: none; } }

/* Section eyebrow */
.landing-root .sec-eyebrow {
  display: inline-block;
  font-family: 'Geist Mono', monospace; font-size: 11px;
  letter-spacing: 0.16em; text-transform: uppercase; color: var(--c-terracotta);
}

/* Footer */
.landing-root footer { padding: 56px 0 36px; }
.landing-root .foot-grid { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; gap: 36px; }
@media (max-width: 720px) { .landing-root .foot-grid { grid-template-columns: 1fr 1fr; } }
.landing-root .foot-grid .desc { font-family: 'Instrument Serif', serif; font-size: 15px; color: var(--c-ink-soft); line-height: 1.5; max-width: 32ch; margin-top: 14px; }
.landing-root .foot-col h5 { font-family: 'Geist Mono', monospace; font-size: 11px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--c-mute); margin: 0 0 16px; }
.landing-root .foot-col a { display: block; font-size: 14px; color: var(--c-coffee); margin-bottom: 10px; }
.landing-root .foot-col a:hover { color: var(--c-terracotta); }
.landing-root .foot-bottom { margin-top: 48px; padding-top: 24px; border-top: 1px solid var(--c-line); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 14px; font-family: 'Geist Mono', monospace; font-size: 11px; color: var(--c-mute); letter-spacing: 0.06em; }

/* Blog prose */
.blog-prose { font-family: 'Instrument Serif', serif; font-size: 18px; line-height: 1.7; color: var(--c-ink-soft); }
.blog-prose h2 { font-family: 'Geist', sans-serif; font-weight: 600; font-size: 28px; margin: 48px 0 16px; letter-spacing: -0.02em; color: var(--c-coffee); }
.blog-prose h3 { font-family: 'Geist', sans-serif; font-weight: 600; font-size: 22px; margin: 36px 0 12px; color: var(--c-coffee); }
.blog-prose p { margin: 0 0 20px; }
.blog-prose a { color: var(--c-terracotta); text-decoration: underline; text-underline-offset: 3px; }
.blog-prose a:hover { color: var(--c-terracotta-deep); }
.blog-prose ul, .blog-prose ol { padding-left: 24px; margin: 0 0 20px; }
.blog-prose li { margin-bottom: 8px; }
.blog-prose blockquote { border-left: 3px solid var(--c-terracotta); padding-left: 20px; margin: 24px 0; font-style: italic; color: var(--c-mute); }
.blog-prose code { font-family: 'Geist Mono', monospace; font-size: 0.9em; background: var(--c-bone-2); padding: 2px 6px; border-radius: 4px; }
.blog-prose pre { background: var(--c-coffee); color: var(--c-bone); padding: 20px; border-radius: 12px; overflow-x: auto; margin: 24px 0; }
.blog-prose pre code { background: none; padding: 0; color: inherit; }
.blog-prose img { max-width: 100%; height: auto; border-radius: 12px; margin: 24px 0; }
.blog-prose em { color: var(--c-terracotta); }
.blog-prose strong { color: var(--c-coffee); font-weight: 600; }
.blog-prose hr { border: none; border-top: 1px solid var(--c-line); margin: 40px 0; }

/* Blog navigation */
.blog-back { font-family: 'Geist Mono', monospace; font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--c-terracotta); display: inline-block; margin-bottom: 24px; }
.blog-back:hover { text-decoration: underline; }
.blog-title { font-family: 'Geist', sans-serif; font-weight: 700; font-size: clamp(32px, 5vw, 48px); line-height: 1.1; letter-spacing: -0.03em; margin: 14px 0 0; }
.blog-title em { font-family: 'Instrument Serif', serif; font-style: italic; font-weight: 500; color: var(--c-terracotta); }
.blog-description { font-family: 'Instrument Serif', serif; font-size: 20px; color: var(--c-ink-soft); margin: 16px 0 40px; max-width: 60ch; line-height: 1.5; }
.blog-byline { font-family: 'Geist Mono', monospace; font-size: 13px; letter-spacing: 0.04em; color: var(--c-mute); margin: 16px 0 40px; }

/* Blog listing */
.blog-list { display: flex; flex-direction: column; gap: 0; margin-top: 48px; max-width: 780px; }
.blog-card { padding: 28px 0; border-bottom: 1px solid var(--c-line); }
.blog-card:first-child { border-top: 1px solid var(--c-line); }
.blog-card-date { font-family: 'Geist Mono', monospace; font-size: 11px; letter-spacing: 0.14em; color: var(--c-mute); text-transform: uppercase; }
.blog-card-title { font-family: 'Geist', sans-serif; font-weight: 600; font-size: 22px; letter-spacing: -0.015em; margin: 8px 0 6px; }
.blog-card-title a { color: var(--c-coffee); }
.blog-card-title a:hover { color: var(--c-terracotta); }
.blog-card-desc { font-family: 'Instrument Serif', serif; font-size: 16px; color: var(--c-ink-soft); line-height: 1.5; }

/* Reset */
body { margin: 0; }
`;

// ── Main ──

// 1. Clean + create output dir
if (fs.existsSync(DIST_BLOG)) fs.rmSync(DIST_BLOG, { recursive: true });
fs.mkdirSync(DIST_BLOG, { recursive: true });

// 2. Read and parse all posts
const postFiles = fs.readdirSync(POSTS_DIR).filter(f => f.endsWith(".md"));
const posts = postFiles.map(file => {
  const raw = fs.readFileSync(path.join(POSTS_DIR, file), "utf-8");
  const { data, content } = matter(raw);
  const htmlContent = marked.parse(content, { gfm: true });
  return { ...data, _html: htmlContent };
}).sort((a, b) => new Date(b.date) - new Date(a.date));

console.log(`[build-blog] Found ${posts.length} post(s)`);

// 3. Generate individual post pages
for (const post of posts) {
  const dir = path.join(DIST_BLOG, post.slug);
  fs.mkdirSync(dir, { recursive: true });
  const html = renderPostPage(post, post._html);
  fs.writeFileSync(path.join(dir, "index.html"), html);
  console.log(`  → /blog/${post.slug}`);
}

// 4. Generate listing page
fs.writeFileSync(path.join(DIST_BLOG, "index.html"), renderListingPage(posts));
console.log("  → /blog (listing)");

// 5. Write blog.css
fs.writeFileSync(path.join(DIST_BLOG, "blog.css"), BLOG_CSS);
console.log("  → /blog/blog.css");

// 6. Update sitemap
if (fs.existsSync(DIST_SITEMAP)) {
  let sitemap = fs.readFileSync(DIST_SITEMAP, "utf-8");
  // Strip any previous blog entries (idempotent re-runs)
  sitemap = sitemap.replace(/\s*<url>\s*<loc>https:\/\/coachaira\.tech\/blog[^<]*<\/loc>[\s\S]*?<\/url>/g, "");
  let blogEntries = `  <url>\n    <loc>${SITE}/blog</loc>\n    <changefreq>weekly</changefreq>\n    <priority>0.7</priority>\n  </url>\n`;
  for (const post of posts) {
    const lastmod = post.date instanceof Date ? post.date.toISOString().split("T")[0] : post.date;
    blogEntries += `  <url>\n    <loc>${SITE}/blog/${post.slug}</loc>\n    <lastmod>${lastmod}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>\n`;
  }
  sitemap = sitemap.replace("</urlset>", blogEntries + "</urlset>");
  fs.writeFileSync(DIST_SITEMAP, sitemap);
  console.log("  → sitemap.xml updated");
}

console.log("[build-blog] Done.");
