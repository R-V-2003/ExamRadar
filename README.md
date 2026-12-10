# ExamRadar AI — Qualification-Based Govt Exam Discovery & Daily Knowledge Automation

**ExamRadar AI** solves a real problem faced by millions of Indian students & graduates (especially B.Tech / CS / IT / Diploma graduates): *"Which government & PSU exams am I actually eligible for, when do forms open, what is the salary & syllabus, and how do I track daily updates without checking 10 sarkari portals?"*

---

## Core Architecture (Problem Statement + AI Automation)

1. **Qualification-Driven Eligibility Engine (`server/services/eligibilityMatcher.js`)**
   - Input your **Degree** (`B.Tech`, `B.E.`, `BCA`, `MCA`, `M.Tech`, `B.Sc CS/IT`, `Diploma`, `12th`, `Any Graduate`), **Branch** (`CS`, `IT`, `ECE`, `EE`, `ME`, `CE`), **Age**, **Category** (`OBC +3 / SC-ST +5 / PwBD +10`), and **Aggregate %**.
   - Deterministically filters eligible Indian Govt / PSU / Banking / State IT / Defence exams with exact match reasons, age boundaries, pay scales (`₹`), and live application countdowns.

2. **Self-Updating & Deduplicating Knowledge Engine (`knowledge/` + `server/services/knowledgeStore.js`)**
   - Stores clean, structured per-exam records in `knowledge/exams/*.json` and auto-generates a unified human-readable sheet at `knowledge/KNOWLEDGE_MASTER.md`.
   - **Zero-Duplicate Content Hashing:** Computes SHA-256 canonical fingerprints per exam:
     - **Identical facts discovered:** Write skipped (`0` duplicate bloat).
     - **Extended deadline, new vacancies, or revised date:** Updates only changed fields while preserving verified syllabus/salary records and appends to `knowledge/changelog.json`.
     - **New recruitment:** Indexes a fresh exam entry automatically.

3. **Autonomous Daily Crawler (`server/services/discoveryCrawler.js` + `.github/workflows/daily-crawl.yml`)**
   - Runs automatically every day at **06:30 AM IST** (`cron: "0 1 * * *"`) or manually via **Run Discovery Sync Now** (`POST /api/crawl`).
   - Fetches live Indian recruitment feeds (UPSC official RSS, FreeJobAlert RSS, Google News India govt exam feeds) and structures unseen notices via **Gemini Free API** (`GEMINI_API_KEY`, with resilient deterministic extractor fallback when offline/unconfigured).

4. **Groq Free-Tier Grounded Mentor (`server/services/groqAdvisor.js`)**
   - Filters Knowledge records down to ONLY the user's matched exams (`~1,000–1,400 tokens`) before calling **Groq** (`qwen/qwen3.8-27b`) — staying cleanly under Groq's `8,000 TPM` free ceiling while giving clear, bullet-point answers grounded in verified deadlines and links.

5. **GovPrep AI Bridge**
   - Exam cards for IT/Computer Instructor cadres expose structured syllabus breakdowns and direct practice hooks to [`GovPrep AI` (`Exam-prep`)](https://bci-exam-prep.vercel.app/).

---

## Running Locally

```bash
git clone https://github.com/R-V-2003/ExamRadar.git
cd ExamRadar
npm install
cp .env.example .env
# Optional: Add GEMINI_API_KEY and GROQ_API_KEY in .env (app works offline/with RSS fallback too)

npm run build
npm test
npm start        # http://localhost:5060
```

Run a live discovery sync anytime:
```bash
npm run crawl
```

---

## Deploying Free on Render (`render.yaml`)

1. Push repo to GitHub and open **https://dashboard.render.com/blueprints** → connect repository.
2. Add optional `GEMINI_API_KEY` and `GROQ_API_KEY` environment variables in Render Dashboard and in GitHub Repo Secrets (**Settings → Secrets and variables → Actions**) for the daily GitHub Actions knowledge crawler.
