import { Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { fmt } from './api';
import { useAuth } from './auth';
import Admin from './pages/Admin';
import AdminStats from './pages/AdminStats';
import AdminCharts from './pages/AdminCharts';
import { DealerHome, DealerRoomPage } from './pages/Dealer';
import Study from './pages/Study';
import HandReplay from './pages/HandReplay';
import History from './pages/History';
import Lobby from './pages/Lobby';
import Login from './pages/Login';
import TablePage from './pages/Table';
import Wallet from './pages/Wallet';

function Shell({ children }: { children: React.ReactNode }) {
  const { me, logout } = useAuth();
  return (
    <div className="shell">
      <header className="topbar">
        <NavLink to="/" className="logo">
          <span className="logo-mark">♠</span>MOKER
        </NavLink>
        <nav className="nav">
          <NavLink to="/" end>로비</NavLink>
          <NavLink to="/dealer">딜러 모드</NavLink>
          <NavLink to="/study">공부</NavLink>
          <NavLink to="/history">핸드 기록</NavLink>
          <NavLink to="/wallet">내 지갑</NavLink>
          {me?.isAdmin && <NavLink to="/admin" end>관리자</NavLink>}
          {me?.isAdmin && <NavLink to="/admin/stats">통계</NavLink>}
        </nav>
        <div className="spacer" />
        <div className="points-pill num" title="보유 포인트">
          <span className="coin">P</span>
          {fmt(me?.points ?? 0)}
        </div>
        <div className="user-chip">
          <span className="avatar-sm">{me?.username.slice(0, 1).toUpperCase()}</span>
          <span className="uname">{me?.username}</span>
        </div>
        <button className="btn btn-sm btn-ghost" onClick={logout}>로그아웃</button>
      </header>
      {children}
      <nav className="mobile-nav">
        <NavLink to="/" end><i>♠</i>로비</NavLink>
        <NavLink to="/dealer"><i>🃏</i>딜러</NavLink>
        <NavLink to="/study"><i>🎯</i>공부</NavLink>
        <NavLink to="/history"><i>🂠</i>기록</NavLink>
        <NavLink to="/wallet"><i>◎</i>지갑</NavLink>
        {me?.isAdmin && <NavLink to="/admin" end><i>⚙</i>관리자</NavLink>}
      </nav>
    </div>
  );
}

export default function App() {
  const { me, loading } = useAuth();
  const loc = useLocation();
  if (loading) return null;
  if (!me) return <Login />;
  if (/^\/dealer\/[a-f0-9]+/.test(loc.pathname)) {
    return (
      <Routes>
        <Route path="/dealer/:id" element={<DealerRoomPage />} />
      </Routes>
    );
  }
  if (loc.pathname.startsWith('/table/')) {
    return (
      <Routes>
        <Route path="/table/:id" element={<TablePage />} />
      </Routes>
    );
  }
  return (
    <Shell>
      <Routes>
        <Route path="/" element={<Lobby />} />
        <Route path="/dealer" element={<DealerHome />} />
        <Route path="/study" element={<Study />} />
        <Route path="/history" element={<History />} />
        <Route path="/history/:id" element={<HandReplay />} />
        <Route path="/wallet" element={<Wallet />} />
        <Route path="/admin" element={me.isAdmin ? <Admin /> : <Navigate to="/" />} />
        <Route path="/admin/stats" element={me.isAdmin ? <AdminStats /> : <Navigate to="/" />} />
        <Route path="/admin/charts" element={me.isAdmin ? <AdminCharts /> : <Navigate to="/" />} />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
    </Shell>
  );
}
