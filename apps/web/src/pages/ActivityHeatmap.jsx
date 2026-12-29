import { useLayoutEffect, useRef, useState } from 'react';
import { CalendarDays } from 'lucide-react';

const dayMs = 86400000;
const dateKey = time => new Date(time).toISOString().slice(0, 10);
const months = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });

export default function ActivityHeatmap({ from, to, activity }) {
  // These dates already represent local days. Use UTC arithmetic on their labels
  // to keep 23- and 25-hour days in the correct weekday row.
  const [offset, setOffset] = useState(0);
  const [detail, setDetail] = useState('');
  const scroll = useRef(null);
  useLayoutEffect(() => {
    // On narrow screens, open the calendar at the most recent week.
    scroll.current.scrollLeft = scroll.current.scrollWidth;
  }, [offset, to]);
  const first = Date.parse(from);
  const end = Date.parse(to) - offset * 366 * dayMs;
  const start = Math.max(first, end - 365 * dayMs);
  const monday = start - ((new Date(start).getUTCDay() + 6) % 7) * dayMs;
  const weeks = Math.floor((end - monday) / dayMs / 7) + 1;
  const cells = [];
  let active = 0;
  for (let time = start; time <= end; time += dayMs) {
    const date = dateKey(time);
    const count = activity[date] || 0;
    if (count) active++;
    const day = (time - monday) / dayMs;
    const column = Math.floor(day / 7) + 2;
    if (date.endsWith('-01') && column < weeks) {
      cells.push(<span key={'month' + date} style={{ gridColumn: column, gridRow: 1 }}>{months.format(time)}</span>);
    }
    const text = date + ' · ' + count + (count === 1 ? ' submission' : ' submissions');
    cells.push(<div key={date} role="img" aria-label={text} title={text}
      onMouseEnter={() => setDetail(text)} onClick={() => setDetail(text)}
      className={'heat-cell level-' + Math.min(count, 4)}
      style={{ gridColumn: column, gridRow: day % 7 + 2 }} />);
  }
  return <section className="panel activity" aria-label="Activity heatmap">
    <div className="profile-line">
      <h2><CalendarDays />Activity</h2>
      <span>{active} active {active === 1 ? 'day' : 'days'}</span>
      <div className="legend">Less {[0, 1, 2, 3, 4].map(i =>
        <i key={i} className={'level-' + i} />)} More</div>
    </div>
    <div className="heat-scroll" ref={scroll}>
      <div className="heat-grid" style={{ '--weeks': weeks }} onMouseLeave={() => setDetail('')}>
        {['Mon', 'Wed', 'Fri', 'Sun'].map((name, i) =>
          <span className="weekday" key={name} style={{ gridColumn: 1, gridRow: 2 + i * 2 }}>{name}</span>)}
        {cells}
      </div>
    </div>
    <div className="heat-caption">
      {start > first && <button onClick={() => { setOffset(offset + 1); setDetail(''); }}>Earlier</button>}
      <span>{detail || dateKey(start) + ' – ' + dateKey(end)}</span>
      {offset > 0 && <button onClick={() => { setOffset(offset - 1); setDetail(''); }}>Later</button>}
    </div>
  </section>;
}
