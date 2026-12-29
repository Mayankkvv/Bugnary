import { Problem, Submission } from '@bugnary/shared/models';

const ignored = new Set(['PENDING', 'TESTING', 'SUBMITTED', 'SKIPPED']);
const accepted = new Set(['OK', 'ACCEPTED', 'AC']);
const minimum = 5;
const insufficient = 'not enough data';

export function periodStart(day, range) {
  if (range === 'year') return day.slice(0, 4) + '-01-01';
  if (range === 'month') return day.slice(0, 7) + '-01';
  // Do calendar arithmetic on a local date label, never on a zoned timestamp.
  const monday = new Date(day);
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  return monday.toISOString().slice(0, 10);
}

function increment(counts, key) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function median(values) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

function rankTopics(topics) {
  return [...topics.values()].filter(row => row.attempted >= minimum)
    .map(row => ({
      ...row, wrongFirstShare: row.wrongFirst / row.attempted, unsolvedShare: row.unsolved / row.attempted,
    }))
    .sort((a, b) => b.wrongFirstShare - a.wrongFirstShare || b.unsolvedShare - a.unsolvedShare ||
      a.topic.localeCompare(b.topic, 'en'));
}

export async function profileStats(userId, { range, from, to }, calendar) {
  const days = new Map();
  const periods = new Map();
  const history = new Map();
  let submissions = 0, acceptedCount = 0;

  // Keep earlier attempts for first-attempt and elapsed calculations. The extra
  // UTC day includes every local end-of-day, including west of the date line.
  const until = new Date(to);
  until.setUTCDate(until.getUTCDate() + 2);
  const cursor = Submission.find({ userId, submittedAt: { $lt: until } })
    .select('problemId submittedAt verdict')
    .sort({ submittedAt: 1, externalId: 1, _id: 1 })
    .collation({ locale: 'en', numericOrdering: true }).lean().cursor();

  for await (const row of cursor) {
    const verdict = row.verdict.toUpperCase();
    if (ignored.has(verdict)) continue;
    const day = calendar.format(row.submittedAt);
    if (day > to) continue;
    const key = String(row.problemId);
    const ok = accepted.has(verdict);
    if (!history.has(key)) history.set(key, { first: row.submittedAt, wrongFirst: !ok });
    const problem = history.get(key);
    if (ok && !problem.solved) {
      problem.solved = row.submittedAt;
      problem.solvedInWindow = day >= from;
    }
    if (day < from) continue;
    problem.active = true;
    submissions++;
    if (ok) acceptedCount++;
    increment(days, day);
    increment(periods, periodStart(day, range));
  }

  const active = [...history.keys()].filter(key => history.get(key).active);
  const problems = await Problem.find({ _id: { $in: active } }).select('topics difficulty').lean();
  const topics = new Map();
  const ratings = new Map();
  const seconds = [];
  for (const problem of problems) {
    const state = history.get(String(problem._id));
    for (const topic of new Set(problem.topics)) {
      if (!topics.has(topic)) topics.set(topic, { topic, attempted: 0, wrongFirst: 0, unsolved: 0 });
      const row = topics.get(topic);
      row.attempted++;
      if (state.wrongFirst) row.wrongFirst++;
      if (!state.solved) row.unsolved++;
    }
    if (state.solvedInWindow) {
      increment(ratings, problem.difficulty ?? 'unrated');
      if (state.wrongFirst) seconds.push((state.solved - state.first) / 1000);
    }
  }

  const weakTopics = rankTopics(topics);
  return {
    submissions, accepted: acceptedCount,
    acceptanceRate: submissions >= minimum ? acceptedCount / submissions : insufficient,
    submissionsByPeriod: Array.from(periods, ([start, count]) => ({ start, count })),
    weakTopics: weakTopics.length ? weakTopics : insufficient,
    elapsedTimeToFix: {
      problems: seconds.length,
      medianSeconds: seconds.length >= minimum ? median(seconds) : insufficient,
    },
    activityByDay: Object.fromEntries(days),
    solvedByRating: Object.fromEntries(ratings),
  };
}
