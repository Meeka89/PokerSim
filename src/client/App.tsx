import { lazy, Suspense, useEffect, useState } from 'react';
import { HandEditor } from './HandEditor.tsx';
import { Library, PresetsPage } from './Library.tsx';
import { ReplayView } from './ReplayView.tsx';
import { ChartsPage, useChartBrowserState } from './ChartsPage.tsx';
import { ChartEditorPage } from './ChartEditor.tsx';
import { StudyPage } from './StudyPage.tsx';
import { PostflopCharts } from './PostflopCharts.tsx';
import { DrillPage } from './DrillPage.tsx';
import { DrillHistory } from './DrillHistory.tsx';
import { ObservedPage } from './ObservedPage.tsx';
import { TrendsPage } from './TrendsPage.tsx';
import { PlayPage } from './PlayPage.tsx';
import { PracticeResultsPage } from './PracticeResultsPage.tsx';
import { OpponentsPage } from './OpponentsPage.tsx';

const IcmPracticePage = lazy(() => import('./IcmPracticePage.tsx'));
const TournamentPage = lazy(() => import('./TournamentPage.tsx'));
const TournamentStatsPage = lazy(() => import('./TournamentStatsPage.tsx'));

export function navigate(path: string, replace = false) {
  const url = `#${path}`;
  if (replace) {
    history.replaceState(null, '', url);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else location.hash = path;
}

function useRoute(): string[] {
  // Query parameters (after '?') are read by the pages themselves.
  const read = () => location.hash.replace(/^#\/?/, '').split('?')[0].split('/').filter(Boolean);
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => {
      if (window.dispatchEvent(new Event('poker-route-change', { cancelable: true }))) setRoute(read());
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

type Route = string[];
interface Tab { label: string; href: string; match: (route: Route) => boolean }
interface Section { label: string; tabs: Tab[] }

/** The header groups pages into three sections; the current section's pages show as tabs below it. */
const SECTIONS: Section[] = [
  { label: 'Play', tabs: [
    { label: 'Cash table', href: '#/play', match: (r) => r[0] === 'play' && !r[1] },
    { label: 'Tournaments', href: '#/play/tournaments', match: (r) => r[0] === 'play' && r[1] === 'tournaments' },
    { label: 'Tournament stats', href: '#/play/stats', match: (r) => r[0] === 'play' && r[1] === 'stats' },
    { label: 'ICM practice', href: '#/play/icm', match: (r) => r[0] === 'play' && r[1] === 'icm' },
    { label: 'Results', href: '#/practice-results', match: (r) => r[0] === 'practice-results' },
  ] },
  { label: 'Study', tabs: [
    { label: 'Charts', href: '#/charts', match: (r) => r[0] === 'charts' },
    { label: 'Flashcards', href: '#/study', match: (r) => r[0] === 'study' },
    { label: 'Drills', href: '#/drills', match: (r) => r[0] === 'drills' || r[0] === 'drill' },
    { label: 'Trends', href: '#/trends', match: (r) => r[0] === 'trends' },
  ] },
  { label: 'Records', tabs: [
    { label: 'Hands', href: '#/', match: (r) => !r[0] || r[0] === 'hand' || r[0] === 'new' },
    { label: 'Observed play', href: '#/observed', match: (r) => r[0] === 'observed' },
    { label: 'Opponents', href: '#/opponents', match: (r) => r[0] === 'opponents' },
    { label: 'Presets', href: '#/presets', match: (r) => r[0] === 'presets' },
  ] },
];

function Header({ route }: { route: Route }) {
  const current = SECTIONS.find((section) => section.tabs.some((tab) => tab.match(route))) ?? SECTIONS[2];
  return (
    <header className="app-header">
      <div className="header-top">
        <a href="#/" className="brand">♠ Poker Practice</a>
        <nav aria-label="Sections">
          {SECTIONS.map((section) => <a key={section.label} href={section.tabs[0].href}
            className={section === current ? 'section-link on' : 'section-link'} aria-current={section === current ? 'true' : undefined}>{section.label}</a>)}
        </nav>
      </div>
      <nav className="header-tabs" aria-label={`${current.label} pages`}>
        {current.tabs.map((tab) => <a key={tab.href} href={tab.href} className={tab.match(route) ? 'on' : undefined}
          aria-current={tab.match(route) ? 'page' : undefined}>{tab.label}</a>)}
      </nav>
    </header>
  );
}

export function App() {
  const route = useRoute();
  const [chartBrowser, setChartBrowser] = useChartBrowserState();
  let page;
  if (route[0] === 'new') page = <HandEditor key={`new-${route[1]}`} presetId={route[1]} />;
  else if (route[0] === 'hand' && route[2] === 'edit') page = <HandEditor key={`edit-${route[1]}`} handId={route[1]} />;
  else if (route[0] === 'hand' && route[1]) page = <ReplayView key={location.hash} handId={route[1]} />;
  else if (route[0] === 'presets') page = <PresetsPage />;
  else if (route[0] === 'charts' && route[1] === 'postflop') page = <PostflopCharts />;
  else if (route[0] === 'charts' && route[1]) page = <ChartEditorPage routeKey={location.hash} chartId={route[1]} />;
  else if (route[0] === 'charts') page = <ChartsPage browser={chartBrowser} setBrowser={setChartBrowser} />;
  else if (route[0] === 'study') page = <StudyPage key={location.hash} chartId={route[1]} />;
  else if (route[0] === 'drill' && route[1]) page = <DrillPage key={location.hash} chartId={route[1]} />;
  else if (route[0] === 'drills') page = <DrillHistory />;
  else if (route[0] === 'observed') page = <ObservedPage />;
  else if (route[0] === 'trends') page = <TrendsPage />;
  else if (route[0] === 'practice-results') page = <PracticeResultsPage />;
  else if (route[0] === 'play' && route[1] === 'icm') page = <Suspense fallback={<p>Loading payout practice…</p>}><IcmPracticePage /></Suspense>;
  else if (route[0] === 'play' && route[1] === 'stats') page = <Suspense fallback={<p>Loading tournament stats…</p>}><TournamentStatsPage /></Suspense>;
  else if (route[0] === 'play' && route[1] === 'tournaments') page = <Suspense fallback={<p>Loading tournaments…</p>}>
    <TournamentPage key={route[2] ?? 'lobby'} id={route[2]} />
  </Suspense>;
  else if (route[0] === 'play') page = <PlayPage key={location.hash} />;
  else if (route[0] === 'opponents') page = <OpponentsPage />;
  else page = <Library />;
  return (
    <>
      <Header route={route} />
      <main>{page}</main>
    </>
  );
}
