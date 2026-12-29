import { useState } from 'react';
import { Tag } from 'lucide-react';
import { MISTAKE_CATEGORIES } from '@bugnary/shared';
import { request } from '../api.js';

export function categoryName(key) {
  return key[0].toUpperCase() + key.slice(1).replaceAll('_', ' ');
}

export default function MistakeLabel({ token, expire, sessionId, saved, onSave }) {
  const [category, setCategory] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSave(await request('mistakes', { token, expire, body: { sessionId, category } }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return <form className="mistake-form" onSubmit={save}>
    <Tag size={17} />
    <select aria-label="Mistake label" value={category} disabled={busy}
      onChange={e => { setCategory(e.target.value); setError(''); }}>
      <option value="">Add or correct mistake</option>
      {MISTAKE_CATEGORIES.map(key => <option key={key} value={key}>{categoryName(key)}</option>)}
    </select>
    <button disabled={!category || busy || category === saved}>
      {busy ? 'Saving…' : category && category === saved ? 'Label saved' : 'Save label'}
    </button>
    {error && <span role="alert">{error}</span>}
  </form>;
}
