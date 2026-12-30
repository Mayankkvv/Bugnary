import { useCallback, useState } from 'react';
import { ArrowRight, Bug, Eye, EyeOff, LockKeyhole, Mail, User } from 'lucide-react';
import { request } from './api.js';
import Workspace from './Workspace.jsx';
import chip from './chip.svg';

export function Brand() {
  return <div className="brand"><span><Bug size={23} /></span>Bugnary</div>;
}

function Auth({ signedIn, expired }) {
  const [register, setRegister] = useState(false);
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(expired ? 'Session expired. Please log in again.' : '');
  async function submit(event) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    if (!body.inviteCode) delete body.inviteCode;
    setPending(true);
    setError('');
    try {
      const account = await request(register ? 'auth/register' : 'auth/login', { body });
      signedIn(account.token);
    } catch (err) {
      setError(err.message);
      setPending(false);
    }
  }
  return <main className="auth">
    <section className="hero">
      <Brand />
      <div className="intro">
        <h1>See how your<br /><em>C++ code</em> runs.</h1>
        <img src={chip} alt="" />
      </div>
    </section>
    <section className="access">
      <form onSubmit={submit}>
        <h2>{register ? 'Create account' : 'Welcome back'}</h2>
        <p>{register ? 'Get started with Bugnary.' : 'Log in to your Bugnary workspace.'}</p>
        {register && <label>Name<div className="field"><User />
          <input name="name" required maxLength={100} autoComplete="name" placeholder="Your name" />
        </div></label>}
        {register && <label>Invitation code<div className="field"><LockKeyhole />
          <input name="inviteCode" type="password" autoComplete="off" maxLength={256}
            placeholder="Enter your code if required" />
        </div></label>}
        <label>Email address<div className="field"><Mail />
          <input name="email" type="email" required autoComplete="email" placeholder="you@example.com" />
        </div></label>
        <label htmlFor="password">Password</label>
        <div className="field"><LockKeyhole />
          <input id="password" name="password" required minLength={register ? 8 : 1}
            type={visible ? 'text' : 'password'} placeholder={register ? 'At least 8 characters' : 'Enter your password'}
            autoComplete={register ? 'new-password' : 'current-password'} />
          <button type="button" aria-label={visible ? 'Hide password' : 'Show password'}
            onClick={() => setVisible(!visible)}>{visible ? <EyeOff /> : <Eye />}</button>
        </div>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={pending}>
          {pending ? 'Please wait…' : register ? 'Create account' : 'Log in'} <ArrowRight />
        </button>
        <div className="switch">{register ? 'Already have an account? ' : 'New to Bugnary? '}
          <button type="button" disabled={pending} onClick={() => {
            setRegister(!register); setError(''); setVisible(false);
          }}>{register ? 'Log in' : 'Create account'}</button>
        </div>
      </form>
    </section>
  </main>;
}

const key = 'bugnary.token';

export default function App() {
  const [token, setToken] = useState(() => sessionStorage.getItem(key));
  const [expired, setExpired] = useState(false);
  const logout = useCallback((expired = false) => {
    sessionStorage.removeItem(key);
    setExpired(expired);
    setToken(null);
  }, []);
  const expire = useCallback(() => logout(true), [logout]);
  if (!token) return <Auth expired={expired} signedIn={value => {
    sessionStorage.setItem(key, value);
    setToken(value);
  }} />;
  return <Workspace token={token} expire={expire} logout={logout} brand={<Brand />} />;
}
