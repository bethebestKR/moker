import { useState } from 'react';
import { api, setToken, type Me } from '../api';
import { useAuth } from '../auth';
import { PCard } from '../components/Card';

export default function Login() {
  const { setMe } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [password2, setPassword2] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (mode === 'register' && !password2) return setError('아래 "비밀번호 확인" 칸에 비밀번호를 한 번 더 입력해 주세요');
    if (mode === 'register' && password !== password2) return setError('"비밀번호"와 "비밀번호 확인"이 서로 다릅니다. 두 칸을 똑같이 입력해 주세요');
    setBusy(true);
    try {
      const r = await api<{ token: string; user: Me }>('/' + mode, { username, password });
      setToken(r.token);
      setMe(r.user);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }

  return (
    <div className="auth-wrap">
      <div className="auth">
        <div className="logo"><span className="logo-mark">♠</span>MOKER</div>
        <p className="auth-sub">친구들과 즐기는 텍사스 홀덤</p>
        <div className="auth-cards">
          <PCard card="As" w={54} />
          <PCard card="Kh" w={54} />
          <PCard card="Qd" w={54} />
        </div>
        <div className="seg" style={{ marginBottom: 16 }}>
          <button className={mode === 'login' ? 'on' : ''} onClick={() => { setMode('login'); setError(''); }}>로그인</button>
          <button className={mode === 'register' ? 'on' : ''} onClick={() => { setMode('register'); setError(''); }}>회원가입</button>
        </div>
        <form onSubmit={submit}>
          <label className="field">
            <span>아이디</span>
            <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" placeholder={mode === 'register' ? '2~16자 (한글/영문/숫자/_)' : ''} />
          </label>
          <label className="field">
            <span>비밀번호</span>
            <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
          </label>
          {mode === 'register' && (
            <label className="field">
              <span>비밀번호 확인</span>
              <input className="input" type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" placeholder="위 비밀번호를 한 번 더 입력" />
              {password2 && password !== password2 && <small style={{ color: 'var(--red, #ef4444)' }}>위 비밀번호와 다릅니다</small>}
              {password2 && password === password2 && <small style={{ color: 'var(--green, #22c55e)' }}>✓ 일치합니다</small>}
            </label>
          )}
          <div className="error-text">{error}</div>
          <button className="btn btn-primary btn-lg btn-block" disabled={busy || !username || !password}>
            {mode === 'login' ? '로그인' : '가입하고 시작하기'}
          </button>
          {mode === 'register' && <p className="hint" style={{ textAlign: 'center', margin: 0 }}>첫 번째 가입자는 자동으로 관리자가 됩니다</p>}
        </form>
      </div>
    </div>
  );
}
