import { setTimeout as sleep } from 'node:timers/promises';
import { statusPage } from '@bugnary/shared';
import { CodeforcesImport, Problem, Submission, withAccountWrite } from '@bugnary/shared/models';

const site = 'codeforces';
const source = 'cf_api';
const pageSize = 500;
const gate = 'bugnary:codeforces:next-request';

class ImportError extends Error {}

// The slot is shared by all workers using this Redis instance, including retries.
async function reserve(redis) {
  while (!await redis.set(gate, '1', 'PX', 2100, 'NX')) {
    await sleep(Math.max(50, await redis.pttl(gate)));
  }
}

export function statusClient(redis, fetchPage = fetch) {
  return async (handle, from, count) => {
    const url = new URL('https://codeforces.com/api/user.status');
    url.search = new URLSearchParams({ handle, from, count, lang: 'en' });
    for (let attempt = 0; attempt < 2; attempt++) {
      await reserve(redis);
      let response, data;
      try {
        response = await fetchPage(url, { signal: AbortSignal.timeout(15000), redirect: 'error' });
        data = await response.json();
      } catch {
        // Transport errors and non-JSON outage pages are handled below.
      }
      const comment = String(data?.comment ?? '');
      if (response?.status === 429 || /call limit exceeded/i.test(comment)) {
        const after = response.headers.get('retry-after');
        const delay = !after ? 5000 : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now();
        await redis.set(gate, '1', 'PX', Math.max(5000, delay || 0));
        if (attempt || delay > 15000) throw new ImportError('rate_limited');
        continue;
      }
      if (data?.status === 'FAILED' && /handle|user.*not found/i.test(comment)) {
        throw new ImportError('invalid_handle');
      }
      if (!response?.ok || !data || data.status === 'FAILED') {
        if (attempt) throw new ImportError('api_unavailable');
        continue;
      }
      const page = statusPage.safeParse(data.result);
      if (data.status !== 'OK' || !page.success || page.data.length > count) {
        throw new ImportError('invalid_response');
      }
      return page.data;
    }
  };
}

function problemFields({ contestId, problemsetName, index, name, tags, rating }) {
  const part = encodeURIComponent(index);
  const externalId = contestId ? contestId + '/' + part : 'set/' + encodeURIComponent(problemsetName) + '/' + part;
  const path = contestId >= 100000 ? 'gym/' + contestId + '/problem/' + part
    : contestId ? 'problemset/problem/' + externalId : 'problemsets/' + encodeURIComponent(problemsetName) + '/problem/' + part;
  return { externalId, title: name, url: 'https://codeforces.com/' + path, topics: tags, difficulty: rating ?? null };
}

async function savePage(userId, rows) {
  const problems = new Map();
  const entries = rows.map(row => {
    const problem = problemFields(row.problem);
    problems.set(problem.externalId, problem);
    return { row, key: problem.externalId };
  });
  await Problem.bulkWrite([...problems].map(([externalId, fields]) => ({
    updateOne: { filter: { site, externalId }, update: { $set: fields }, upsert: true },
  })));
  const docs = await Problem.find({ site, externalId: { $in: [...problems.keys()] } }, '_id externalId').lean();
  const ids = new Map(docs.map(doc => [doc.externalId, doc._id]));
  return Submission.bulkWrite(entries.map(({ row, key }) => ({
    updateOne: {
      filter: { userId, source, externalId: String(row.id) },
      update: { $set: {
        problemId: ids.get(key), verdict: row.verdict ?? 'PENDING',
        submittedAt: new Date(row.creationTimeSeconds * 1000),
      } },
      upsert: true,
    },
  })));
}

export async function failImport(job, error = 'worker_failed') {
  await CodeforcesImport.updateOne({ _id: job.data.importId, status: { $in: ['queued', 'running'] } },
    [{ $set: { status: { $cond: [{ $gt: ['$pages', 0] }, 'partial', 'failed'] }, error } }],
    { updatePipeline: true });
}

export async function processImport(job, readPage, count = pageSize) {
  const task = await CodeforcesImport.findOneAndUpdate(
    { _id: job.data.importId, status: 'queued' }, { status: 'running' }, { returnDocument: 'after' });
  if (!task) return failImport(job);
  try {
    let oldest = Infinity;
    for (let from = 1; ; from += count) {
      const rows = await readPage(task.handle, from, count);
      if (!rows.length) break;
      // New submissions can shift the descending pages between calls.
      const fresh = rows.filter(row => row.id < oldest);
      if (!fresh.length && rows.length === count) throw new ImportError('pagination_stalled');
      if (fresh.length) {
        const saved = await withAccountWrite(task.userId, async () => {
          const result = await savePage(task.userId, fresh);
          task.pages++;
          task.processed += fresh.length;
          task.inserted += result.upsertedCount;
          task.updated += result.modifiedCount;
          await task.save();
        });
        if (!saved) return;
        oldest = fresh.at(-1).id;
      }
      if (rows.length < count) break;
    }
    task.status = 'done';
    await task.save();
  } catch (err) {
    await failImport(job, err instanceof ImportError ? err.message : 'worker_failed');
  }
}
