import { Component, type ReactNode, StrictMode, useEffect, useState } from 'react';
import { tr } from '../ui/i18n.ts';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/figtree';
import '../ui/base.css';
import './app.css';
import { Icon, Logo, Toasts } from '../ui/kit.tsx';
import { ConsentUpdate, Gate, Onboarding } from './gate.tsx';
import { CheckIn, Profile, Schedule } from './participant.tsx';
import { Door, Live, Manage, Unlock } from './organizer.tsx';
import { boot, keepLinkCode, lockOrganizer, refresh, useStore } from './store.ts';

keepLinkCode();

const TABS = [['raspored', 'calendar', 'Schedule'], ['prijava', 'ring', 'Check-in'], ['profil', 'user', 'Profile']] as const;
const ORG = [['uzivo', 'live', 'Live'], ['vrata', 'door', 'Door'], ['radionice', 'list', 'Sessions']] as const;

function App() {
  const s = useStore();
  const [tab, setTab] = useState<string>(() => (TABS.some(([k]) => `#${k}` === location.hash) ? location.hash.slice(1) : 'prijava'));
  const [unlock, setUnlock] = useState(false);
  useEffect(() => { if (s.orgOpen) setTab('uzivo'); else setTab((x) => (ORG.some(([k]) => k === x) ? 'profil' : x)); }, [s.orgOpen]);

  if (s.phase === 'boot') return <div className="empty" style={{ minHeight: '100dvh', alignContent: 'center' }}><Logo size={72} /></div>;
  if (s.phase === 'out' || !s.snap) return <Gate />;
  if (!s.snap.me.onboarded) return <Onboarding />;
  if (s.snap.me.gdprCurrent === false && s.snap.legal && !s.offline) return <ConsentUpdate />;

  const org = s.orgOpen && s.org;
  const tabs = org ? ORG : TABS;
  return (
    <div className={`shell ${org ? 'org' : ''}`}>
      <header className="top">
        <span className="brand"><Logo size={30} />{org ? s.org!.name : s.snap.org?.name}</span>
        {s.snap.demo && <span className="tag gold">{tr('Demo')}</span>}
        <span className="end row">
          {s.queue.length > 0 ? <button className="net" onClick={() => void refresh()}><Icon name={s.offline ? 'offline' : 'upload'} size={17} />{s.offline ? tr('Waiting to send: {0}', [s.queue.length]) : tr('Sending')}</button>
            : s.offline && <span className="net"><Icon name="offline" size={17} />{tr('Offline')}</span>}
          {org && <button className="icon-btn" onClick={lockOrganizer} aria-label={tr('Lock organizer mode')}><Icon name="lock" /></button>}
        </span>
      </header>
      <main className="view" key={tab}>
        {org ? (tab === 'vrata' ? <Door /> : tab === 'radionice' ? <Manage /> : <Live />) : tab === 'raspored' ? <Schedule /> : tab === 'profil' ? <Profile onOrganizer={() => setUnlock(true)} /> : <CheckIn />}
      </main>
      <nav className="tabs" aria-label={tr('Main menu')}>
        {tabs.map(([k, icon, label]) => <button key={k} aria-current={tab === k ? 'page' : undefined} onClick={() => { setTab(k); history.replaceState(null, '', `#${k}`); }}><Icon name={icon} size={25} />{tr(label)}</button>)}
      </nav>
      {unlock && s.snap.organizer && <Unlock onClose={() => setUnlock(false)} />}
    </div>
  );
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <div className="empty" style={{ minHeight: '100dvh', alignContent: 'center' }}><Logo size={64} /><p>{tr('Something went wrong. Your records are saved on this phone.')}</p><button className="btn" onClick={() => location.reload()}>{tr('Open again')}</button></div> : this.props.children; }
}

createRoot(document.getElementById('root')!).render(<StrictMode><Boundary><App /><Toasts /></Boundary></StrictMode>);
void boot();

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  const tt = (globalThis as any).trustedTypes?.createPolicy('app', { createScriptURL: (u: string) => { if (u !== '/sw.js') throw new Error('blocked'); return u; } });
  void navigator.serviceWorker.register(tt ? tt.createScriptURL('/sw.js') : '/sw.js').catch((e) => console.error(e));
}
