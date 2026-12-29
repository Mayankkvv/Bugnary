import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3, CheckCircle2, Clock3, FileCode2, Globe2, ListRestart, Target, Tags, Trophy,
} from 'lucide-react';
import { request } from '../api.js';
import { categoryName } from '../components/MistakeLabel.jsx';
import ActivityHeatmap from './ActivityHeatmap.jsx';
import DeleteAccount from './DeleteAccount.jsx';
import CodeforcesImport from './CodeforcesImport.jsx';
import './profile.css';

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const day = new Intl.DateTimeFormat('sv-SE');
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

function initialFilters() {
  const today = new Date();
  const from = new Date(today);
  from.setFullYear(today.getFullYear() - 1);
  from.setDate(from.getDate() + 1);
  return { range: 'month', from: day.format(from), to: day.format(today), timeZone: zone };
}

function useResource(path, token, expire, version) {
  const [state, setState] = useState({});
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const { signal } = controller;
    setState({});
    request(path, { token, expire, signal }).then(data => {
      if (!signal.aborted) setState({ data });
    }).catch(err => {
      if (!signal.aborted) setState({ error: err.message });
    });
    return () => controller.abort();
  }, [path, token, expire, version, retry]);
  return { ...state, retry: () => setRetry(n => n + 1) };
}

function Feedback({ resource, name }) {
  return resource.error ? <p role="alert">Could not load {name}. {resource.error}{' '}
    <button onClick={resource.retry}>Retry</button></p> : <p role="status">Loading {name}…</p>;
}

function elapsed(seconds) {
  if (typeof seconds !== 'number') return seconds;
  if (seconds < 60) return seconds + ' sec';
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' hr ' + minutes % 60 + ' min';
}

function Metric({ icon: Icon, label, value, hint }) {
  return <div className="panel metric">
    <h2><Icon />{label}</h2>
    <strong className={value === 'not enough data' ? 'insufficient' : ''}>{value}</strong>
    <span>{hint}</span>
  </div>;
}

function Bars({ rows, empty }) {
  if (!rows.length) return <p>{empty}</p>;
  const max = rows.reduce((peak, [, count]) => Math.max(count, peak), 1);
  return <div className="profile-bars">{rows.map(([label, count]) =>
    <div key={label}><span>{label}</span><div><i style={{ width: count / max * 100 + '%' }} /></div>
      <b>{count}</b></div>)}</div>;
}

function Stats({ data }) {
  const { submissions, accepted, acceptanceRate, elapsedTimeToFix, weakTopics, solvedByRating,
    mistakesByPeriod, submissionsByPeriod, activityByDay, range, from, to } = data;
  const solved = Object.values(solvedByRating).reduce((a, b) => a + b, 0);
  return <>
    {!submissions && <p className="profile-empty">No judged submissions in this period. Import history or change the dates.</p>}
    <div className="metrics">
      <Metric icon={FileCode2} label="Submissions" value={submissions} hint={accepted + ' accepted'} />
      <Metric icon={CheckCircle2} label="Acceptance rate"
        value={typeof acceptanceRate === 'number' ? percent.format(acceptanceRate) : acceptanceRate}
        hint={submissions < 5 ? 'Needs 5 judged submissions' : 'Of judged submissions'} />
      <Metric icon={Trophy} label="Problems solved" value={solved} hint="First accepted in this period" />
      <Metric icon={Clock3} label="Elapsed time to fix" value={elapsed(elapsedTimeToFix.medianSeconds)}
        hint={elapsedTimeToFix.problems < 5 ? 'Needs 5 fixed problems' : 'Median across ' + elapsedTimeToFix.problems + ' fixes'} />
    </div>
    <ActivityHeatmap key={from + to} from={from} to={to} activity={activityByDay} />
    <div className="profile-grid">
      <section className="panel">
        <h2><BarChart3 />Submissions by {range}</h2>
        <Bars rows={submissionsByPeriod.map(p => [p.start, p.count])} empty="No submissions to show." />
      </section>
      <section className="panel">
        <h2><Target />Weak topics</h2>
        {Array.isArray(weakTopics) ? <div className="profile-scroll"><table>
          <thead><tr><th>Topic</th><th>Attempted</th><th>Wrong first</th><th>Unsolved</th></tr></thead>
          <tbody>{weakTopics.map(row => <tr key={row.topic}>
            <td>{row.topic}</td><td>{row.attempted}</td>
            <td>{percent.format(row.wrongFirstShare)}</td><td>{percent.format(row.unsolvedShare)}</td>
          </tr>)}</tbody>
        </table></div> : <p>{weakTopics} · Attempt at least 5 different problems in a topic.</p>}
      </section>
      <section className="panel">
        <h2><Tags />Mistakes by {range}</h2>
        {mistakesByPeriod.length ? <div className="profile-scroll"><table>
          <thead><tr><th>Period start</th><th>Category</th><th>Count</th></tr></thead>
          <tbody>{mistakesByPeriod.flatMap(({ start, counts }) => Object.entries(counts).map(([key, count]) =>
            <tr key={start + key}><td>{start}</td><td>{categoryName(key)}</td><td>{count}</td></tr>))}</tbody>
        </table></div> : <p>No mistakes labelled in this period.</p>}
      </section>
      <section className="panel">
        <h2><Trophy />Solved by rating</h2>
        <Bars rows={Object.entries(solvedByRating)} empty="No problems solved in this period." />
      </section>
    </div>
  </>;
}

function Revisions({ resource }) {
  const rows = resource.data?.revisions;
  return <section className="panel revisions" aria-label="Revision queue">
    <div className="profile-line"><h2><ListRestart />Revision queue</h2>
      {rows && <span>{rows.length} due now · All dates</span>}
    </div>
    {!rows ? <Feedback resource={resource} name="revisions" /> : !rows.length ? <p>No revisions due.</p>
      : <div className="profile-scroll"><table>
        <thead><tr><th>Problem</th><th>Rating</th><th>Stage</th><th>Due</th></tr></thead>
        <tbody>{rows.map(({ problem, stage, dueAt }) => <tr key={problem._id}>
          <td>{problem.url?.startsWith('https://codeforces.com/')
            ? <a href={problem.url} target="_blank" rel="noreferrer">{problem.title}</a> : problem.title}</td>
          <td>{problem.difficulty ?? 'Unrated'}</td><td>{stage} / 3</td>
          <td><time dateTime={dueAt}>{new Date(dueAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time></td>
        </tr>)}</tbody>
      </table></div>}
  </section>;
}

export default function Profile({ visible, token, expire, logout }) {
  const [filters, setFilters] = useState(initialFilters);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion(n => n + 1), []);
  const valid = filters.from && filters.to && filters.from <= filters.to;
  const account = useResource(visible && 'auth/me', token, expire);
  const stats = useResource(visible && valid && 'profile/stats?' + new URLSearchParams(filters), token, expire, version);
  const queue = useResource(visible && 'profile/revisions', token, expire, version);

  if (!visible) return null;
  return <div className="profile">
    <div className="profile-line profile-top">
      <div><h1>Profile</h1><p>LeetCode history is partial.</p></div>
      {account.data ? <CodeforcesImport user={account.data.user} token={token} expire={expire} refresh={refresh} />
        : <Feedback resource={account} name="account" />}
    </div>
    <div className="profile-line profile-filters">
      <div role="group" aria-label="Group by">{['week', 'month', 'year'].map(range =>
        <button key={range} aria-pressed={filters.range === range}
          onClick={() => setFilters({ ...filters, range })}>{categoryName(range)}</button>)}</div>
      {['from', 'to'].map(key => <label key={key}>{categoryName(key)}
        <input type="date" value={filters[key]} onChange={e => setFilters({ ...filters, [key]: e.target.value })} />
      </label>)}
      <span><Globe2 size={15} />{zone}</span>
    </div>
    {!valid ? <p role="alert">Choose both dates with From on or before To.</p>
      : stats.data ? <Stats data={stats.data} /> : <Feedback resource={stats} name="statistics" />}
    <Revisions resource={queue} />
    {account.data && <DeleteAccount user={account.data.user} token={token} expire={expire} logout={logout} />}
  </div>;
}
