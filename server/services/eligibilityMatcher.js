// Deterministic Indian Government Exam Eligibility Engine
// Matches degree hierarchy, technical branches, age limits + category relaxations, and sectors.

const CATEGORY_RELAXATION = {
  gen: 0,
  ews: 0,
  obc: 3,
  sc: 5,
  st: 5,
  pwbd: 10,
};

const DEGREE_EQUIVALENCE = {
  '12th': ['12th'],
  diploma: ['diploma', '12th'],
  bca: ['bca', 'any_graduate', '12th'],
  bsc_cs: ['bsc_cs', 'bca', 'any_graduate', '12th'],
  bsc_general: ['bsc_general', 'any_graduate', '12th'],
  bcom: ['bcom', 'any_graduate', '12th'],
  ba: ['ba', 'any_graduate', '12th'],
  btech: ['btech', 'be', 'any_graduate', '12th'],
  be: ['be', 'btech', 'any_graduate', '12th'],
  mca: ['mca', 'bca', 'bsc_cs', 'msc_cs', 'btech', 'be', 'any_graduate', '12th'],
  mtech: ['mtech', 'btech', 'be', 'any_graduate', '12th'],
  msc_cs: ['msc_cs', 'bsc_cs', 'mca', 'any_graduate', '12th'],
  any_graduate: ['any_graduate', '12th'],
};

const DEGREE_LABELS = {
  '12th': '12th Pass (10+2)',
  diploma: 'Engineering Diploma (3-Yr)',
  bca: 'BCA',
  bsc_cs: 'B.Sc (CS / IT)',
  bsc_general: 'B.Sc (Physics / Maths / General)',
  bcom: 'B.Com',
  ba: 'B.A.',
  btech: 'B.Tech',
  be: 'B.E.',
  mca: 'MCA',
  mtech: 'M.Tech / M.E.',
  msc_cs: 'M.Sc (CS / IT)',
  any_graduate: 'Any Bachelor Graduate',
};

const BRANCH_LABELS = {
  cs: 'Computer Science / CS',
  it: 'Information Technology',
  ece: 'Electronics & Comm (ECE)',
  ee: 'Electrical Engineering',
  me: 'Mechanical Engineering',
  ce: 'Civil Engineering',
  all: 'Non-Engineering / General',
};

function computeDaysRemaining(applyEnd) {
  if (!applyEnd) return null;
  const parsed = Date.parse(applyEnd);
  if (Number.isNaN(parsed)) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const diffMs = parsed - now.getTime();
  return Math.ceil(diffMs / 86400000);
}

function evaluateExamEligibility(exam, rawProfile = {}) {
  const degree = String(rawProfile.degree || 'btech').toLowerCase();
  const branch = String(rawProfile.branch || 'cs').toLowerCase();
  const age = Number(rawProfile.age) > 0 ? Number(rawProfile.age) : 23;
  const category = String(rawProfile.category || 'gen').toLowerCase();
  const sectorFilter = String(rawProfile.sector || 'all').toLowerCase();
  const percentage = rawProfile.percentage !== undefined && rawProfile.percentage !== '' ? Number(rawProfile.percentage) : null;

  const acceptedDegrees = (exam.eligibility?.degrees || ['any_graduate']).map(d => d.toLowerCase());
  const acceptedBranches = (exam.eligibility?.branches || ['all']).map(b => b.toLowerCase());
  const userSatisfiedDegrees = DEGREE_EQUIVALENCE[degree] || [degree, 'any_graduate'];

  const degreeMatch = acceptedDegrees.some(req => userSatisfiedDegrees.includes(req));
  const branchMatch = acceptedBranches.includes('all') || acceptedBranches.includes(branch) || ['12th', 'bcom', 'ba', 'any_graduate'].includes(degree) && acceptedDegrees.includes('any_graduate');

  const minAge = Number(exam.eligibility?.minAge) || 18;
  const baseMaxAge = Number(exam.eligibility?.maxAge) || 35;
  const relaxationOverride = exam.eligibility?.ageRelaxation?.[category];
  const relaxationYears = relaxationOverride !== undefined ? Number(relaxationOverride) : (CATEGORY_RELAXATION[category] || 0);
  const effectiveMaxAge = baseMaxAge + relaxationYears;

  const ageMatch = age >= minAge && age <= effectiveMaxAge;
  const minPct = Number(exam.eligibility?.minPercentage) || 0;
  const pctMatch = percentage === null || Number.isNaN(percentage) || minPct === 0 || percentage >= minPct;

  const eligible = degreeMatch && branchMatch && ageMatch && pctMatch;
  const reasons = [];
  const blockers = [];

  if (degreeMatch) {
    reasons.push(`${DEGREE_LABELS[degree] || degree.toUpperCase()} meets education requirement`);
  } else {
    blockers.push(`Requires ${acceptedDegrees.map(d => DEGREE_LABELS[d] || d.toUpperCase()).slice(0, 3).join(' / ')}`);
  }

  if (!branchMatch) {
    blockers.push(`Open to ${acceptedBranches.map(b => b.toUpperCase()).join(', ')} streams`);
  } else if (!acceptedBranches.includes('all')) {
    reasons.push(`${(BRANCH_LABELS[branch] || branch.toUpperCase())} branch qualifies`);
  }

  if (ageMatch) {
    reasons.push(
      relaxationYears > 0
        ? `Age ${age} within ${minAge}–${baseMaxAge} (+${relaxationYears} yrs ${category.toUpperCase()} limit = ${effectiveMaxAge})`
        : `Age ${age} within ${minAge}–${effectiveMaxAge} yrs`
    );
  } else {
    blockers.push(`Age ${age} outside ${minAge}–${effectiveMaxAge} yrs range`);
  }

  if (!pctMatch) {
    blockers.push(`Requires ≥${minPct}% aggregate in qualifying degree`);
  } else if (minPct > 0) {
    reasons.push(`Requires ≥${minPct}% aggregate`);
  }

  const daysRemaining = computeDaysRemaining(exam.timeline?.applyEnd);
  let computedStatus = exam.timeline?.status || 'upcoming';
  if (daysRemaining !== null) {
    if (daysRemaining < 0) computedStatus = 'closed';
    else if (daysRemaining <= 7) computedStatus = 'closing_soon';
    else computedStatus = 'open';
  }

  const sectorMatch = sectorFilter === 'all' || exam.sector === sectorFilter;

  let score = 0;
  if (eligible) score += 60;
  if (!acceptedBranches.includes('all') && branchMatch) score += 20; // Specialized tech match boost
  if (computedStatus === 'open' || computedStatus === 'closing_soon') score += 15;
  if (exam.salary?.basicPayInr >= 48000) score += 5;

  return {
    ...exam,
    match: {
      eligible,
      sectorMatch,
      score,
      effectiveMaxAge,
      relaxationYears,
      daysRemaining,
      computedStatus,
      reasons,
      blockers,
    },
  };
}

function matchExamsForProfile(exams, profile = {}, { includeIneligible = false } = {}) {
  const evaluated = exams.map(exam => evaluateExamEligibility(exam, profile));
  return evaluated
    .filter(item => (includeIneligible ? true : item.match.eligible) && item.match.sectorMatch)
    .sort((a, b) => {
      if (a.match.eligible !== b.match.eligible) return a.match.eligible ? -1 : 1;
      const openRank = s => (s === 'closing_soon' ? 0 : s === 'open' ? 1 : s === 'rolling' ? 2 : s === 'upcoming' ? 3 : 4);
      const rDiff = openRank(a.match.computedStatus) - openRank(b.match.computedStatus);
      if (rDiff !== 0) return rDiff;
      return b.match.score - a.match.score;
    });
}

module.exports = {
  DEGREE_LABELS,
  BRANCH_LABELS,
  CATEGORY_RELAXATION,
  evaluateExamEligibility,
  matchExamsForProfile,
  computeDaysRemaining,
};
