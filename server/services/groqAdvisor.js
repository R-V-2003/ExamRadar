// Grounded Groq Free-Tier Exam & Eligibility Mentor
// Filters Knowledge Base to ONLY the user's matched exams (~1,200 tokens max) before querying Groq
// so answers stay fast, accurate, within Groq's 8,000 TPM limit, and resilient when offline/unconfigured.

const { getAllExams, getExamById } = require('./knowledgeStore');
const { matchExamsForProfile, DEGREE_LABELS, BRANCH_LABELS } = require('./eligibilityMatcher');

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';

function compactExamContext(exam) {
  return {
    id: exam.id,
    title: exam.title,
    org: exam.organization,
    eligibleNote: exam.eligibility?.note || '',
    ageLimit: `${exam.eligibility?.minAge || 18}–${exam.match?.effectiveMaxAge || exam.eligibility?.maxAge || 32} yrs`,
    status: exam.match?.computedStatus || exam.timeline?.status,
    applyEnd: exam.timeline?.applyEnd || 'Check cycle notice',
    examDate: exam.timeline?.examDate || 'Check notice',
    salary: exam.salary?.inHandEstimate || exam.salary?.payLevel || '',
    stages: exam.selectionStages || [],
    bullets: (exam.simpleBullets || []).slice(0, 3),
    syllabusTopics: (exam.syllabus?.subjects || []).map(s => `${s.name}: ${(s.topics || []).slice(0, 6).join(', ')}`),
    applyUrl: exam.links?.applyUrl || exam.links?.officialSite || '',
  };
}

function buildDeterministicReply(message, profile, relevantExams, focusedExam) {
  const deg = DEGREE_LABELS[profile?.degree || 'btech'] || 'Graduate';
  const br = BRANCH_LABELS[profile?.branch || 'cs'] || 'General';
  const age = profile?.age || 23;

  if (focusedExam) {
    const bullets = (focusedExam.simpleBullets || []).map(b => `• ${b}`).join('\n');
    const syl = (focusedExam.syllabus?.subjects || [])
      .map(s => `• **${s.name}:** ${(s.topics || []).join(', ')}`)
      .join('\n');
    return [
      `### ${focusedExam.title}`,
      `**Profile Check (${deg}, ${br}, Age ${age}):** ${focusedExam.match?.eligible ? 'Eligible' : 'Review constraints'} — ${focusedExam.match?.reasons?.[0] || focusedExam.eligibility?.note}`,
      '',
      '**Key Points:**',
      bullets || `• Organization: ${focusedExam.organization}`,
      '',
      `**Salary & Timeline:** ${focusedExam.salary?.inHandEstimate || focusedExam.salary?.payLevel} | Exam: ${focusedExam.timeline?.examDate || 'Per cycle'}${focusedExam.timeline?.applyEnd ? ` | Last Date: ${focusedExam.timeline.applyEnd}` : ''}`,
      syl ? `\n**Syllabus Overview:**\n${syl}` : '',
      focusedExam.links?.applyUrl ? `\nOfficial Link: ${focusedExam.links.applyUrl}` : '',
    ].filter(Boolean).join('\n');
  }

  if (!relevantExams.length) {
    return `For **${deg} (${br}, Age ${age})**, no active filters matched in this view. Try clearing the sector filter or opening **All Eligible** to explore general graduate exams like SSC CGL, IBPS PO, UPSC CSE, and RRB NTPC.`;
  }

  const top = relevantExams.slice(0, 5);
  const lines = [
    `Based on your profile (**${deg} • ${br} • Age ${age}**), here are your top matched government exams from ExamRadar Knowledge:`,
    '',
    ...top.map((e, i) =>
      `${i + 1}. **${e.shortName || e.title}** (${e.organization})\n   • Why eligible: ${e.match?.reasons?.[0] || e.eligibility?.note}\n   • Salary: ${e.salary?.inHandEstimate || e.salary?.payLevel}\n   • Cycle / Deadline: ${e.timeline?.applyEnd || e.timeline?.examDate || e.timeline?.frequency}`
    ),
    '',
    'Click any exam card to view its full bullet-point breakdown, syllabus, and official application link.',
  ];
  return lines.join('\n');
}

async function askExamMentor({
  message,
  profile = {},
  focusedExamId = null,
  history = [],
  storeDir,
  groqApiKey = process.env.GROQ_API_KEY || '',
  groqModel = process.env.GROQ_MODEL || 'qwen/qwen3.8-27b',
} = {}) {
  const allExams = getAllExams(storeDir);
  const matched = matchExamsForProfile(allExams, { ...profile, sector: 'all' }, { includeIneligible: false });

  let focusedExam = null;
  if (focusedExamId) {
    const raw = getExamById(focusedExamId, storeDir);
    if (raw) {
      focusedExam = matched.find(m => m.id === raw.id) || raw;
    }
  }

  // Also check if user question explicitly names a specific exam in KB
  const qLower = String(message || '').toLowerCase();
  const mentioned = matched.filter(e =>
    qLower.includes((e.shortName || '').toLowerCase()) ||
    qLower.includes(e.id.replace(/-/g, ' ')) ||
    (e.organization && qLower.includes(e.organization.toLowerCase().split('(')[0].trim()))
  );

  const selected = [];
  const seen = new Set();
  for (const item of [focusedExam, ...mentioned, ...matched]) {
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      selected.push(item);
      if (selected.length >= 5) break;
    }
  }

  if (!groqApiKey) {
    return {
      reply: buildDeterministicReply(message, profile, selected, focusedExam),
      provider: 'knowledge-grounded-offline',
      matchedExamIds: selected.map(e => e.id),
    };
  }

  const contextPayload = {
    userProfile: {
      degree: DEGREE_LABELS[profile.degree || 'btech'] || profile.degree,
      branch: BRANCH_LABELS[profile.branch || 'cs'] || profile.branch,
      age: profile.age || 23,
      category: (profile.category || 'gen').toUpperCase(),
    },
    totalEligibleInKnowledgeBase: matched.length,
    relevantExams: selected.map(compactExamContext),
  };

  const systemPrompt = `You are ExamRadar AI Mentor, reading strictly from verified Indian Govt Exam Knowledge JSON provided below.
Rules:
1. Answer in crisp, simple bullet points (plain language, helpful for students/tech graduates).
2. Cite exact pay scale, age limits, dates, syllabus topics, and official links ONLY from the JSON context. Never invent deadlines or apply URLs.
3. If the user asks about another exam not in the top 5 context slice, state what IS in context and recommend checking the full Knowledge catalog.`;

  const safeHistory = (Array.isArray(history) ? history : [])
    .slice(-4)
    .map(h => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: String(h.content || '').slice(0, 400) }));

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    const res = await fetch(GROQ_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${groqApiKey}`,
      },
      body: JSON.stringify({
        model: groqModel,
        temperature: 0.25,
        max_tokens: 750,
        messages: [
          { role: 'system', content: `${systemPrompt}\n\nVERIFIED KNOWLEDGE CONTEXT:\n${JSON.stringify(contextPayload)}` },
          ...safeHistory,
          { role: 'user', content: String(message || 'Which government exams am I eligible for?') },
        ],
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      return {
        reply: buildDeterministicReply(message, profile, selected, focusedExam),
        provider: `fallback-http-${res.status}`,
        matchedExamIds: selected.map(e => e.id),
      };
    }

    const data = await res.json();
    let content = data?.choices?.[0]?.message?.content || '';
    content = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

    if (!content) {
      return {
        reply: buildDeterministicReply(message, profile, selected, focusedExam),
        provider: 'knowledge-grounded-fallback',
        matchedExamIds: selected.map(e => e.id),
      };
    }

    return {
      reply: content,
      provider: `groq:${groqModel}`,
      matchedExamIds: selected.map(e => e.id),
    };
  } catch {
    return {
      reply: buildDeterministicReply(message, profile, selected, focusedExam),
      provider: 'knowledge-grounded-fallback',
      matchedExamIds: selected.map(e => e.id),
    };
  }
}

module.exports = { askExamMentor, buildDeterministicReply, compactExamContext };
