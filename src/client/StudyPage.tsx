import { useEffect, useMemo, useState } from 'react';
import { chartDefaultAction, classFrequencies, matchCloseness, mixedClasses, spotLabel, type ChartRevision } from '../engine/charts.ts';
import { seededRandom } from '../engine/drill.ts';
import { ALL_CLASSES, classCombos, type HandClass } from '../engine/range.ts';
import { api } from './api.ts';
import { navigate } from './App.tsx';
import { SpotFacts } from './ChartsPage.tsx';
import { CardFace } from './components/CardPicker.tsx';
import { Legend, mixBackground, mixText, optionStyles, RangeGrid } from './components/RangeGrid.tsx';

const LAST_KEY = 'poker-practice.study-last';
type Deck = 'all' | 'mixed' | 'played';
const DECKS: [Deck, string][] = [['all', 'All 169 hands'], ['played', 'Hands that ever play'], ['mixed', 'Mixed hands']];

function hashParams(): URLSearchParams {
  return new URLSearchParams(location.hash.split('?')[1] ?? '');
}

function lastStudied(): { chartId: string; depth: number | null } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null') as { chartId?: unknown; depth?: unknown } | null;
    return typeof saved?.chartId === 'string' ? { chartId: saved.chartId, depth: typeof saved.depth === 'number' ? saved.depth : null } : null;
  } catch {
    return null;
  }
}

const studyHref = (chartId: string, depth: number | null) => `#/study/${encodeURIComponent(chartId)}${depth === null ? '' : `?depth=${depth}`}`;

/** Read-only chart flashcards: pinned spots, the last spot studied, and one chart's hands one at a time. */
export function StudyPage({ chartId }: { chartId?: string }) {
  const [charts, setCharts] = useState<ChartRevision[] | null>(null);
  const [pins, setPins] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    Promise.all([api.listCharts(), api.listStudyPins()]).then(([c, p]) => {
      setCharts(c);
      setPins(p);
    }, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  if (error) return <div className="alert error">Could not load charts: {error}</div>;
  if (!charts) return <p>Loading…</p>;
  const byId = new Map(charts.map((entry) => [entry.chart.id, entry]));
  const current = chartId ? byId.get(chartId) : undefined;
  const last = lastStudied();
  const pinned = pins.flatMap((id) => byId.get(id) ?? []);

  const side = (
    <section className="panel">
      <h2>Pinned spots</h2>
      {pinned.length === 0 ? <p className="muted small">Pin a chart from its page or from a flashcard to keep it here.</p> : (
        <ul className="study-pins">
          {pinned.map(({ chart }) => (
            <li key={chart.id}><a href={studyHref(chart.id, null)} className={chart.id === chartId ? 'on' : undefined}>{chart.name}</a>
              <div className="muted small">{spotLabel(chart.spot)}</div></li>
          ))}
        </ul>
      )}
      {last && byId.has(last.chartId) && last.chartId !== chartId && (
        <p className="small">Last studied: <a href={studyHref(last.chartId, last.depth)}>{byId.get(last.chartId)!.chart.name}</a></p>
      )}
      <p className="muted small">Find any spot with the <a href="#/charts">chart lookup</a>, then choose Study as flashcards.</p>
    </section>
  );

  if (!chartId) {
    return (
      <div>
        <div className="toolbar"><h1>Chart flashcards</h1></div>
        <p className="muted">Study a chart one hand at a time. The answer stays hidden until you press Space. Nothing is graded or saved, and charts cannot be changed here.</p>
        {side}
      </div>
    );
  }
  if (!current) return <div><div className="alert error">That chart is not in the library.</div>{side}</div>;
  return (
    <div className="study-layout">
      <Flashcards key={chartId} entry={current} pinned={pins.includes(chartId)} onPins={setPins} />
      {side}
    </div>
  );
}

function Flashcards({ entry, pinned, onPins }: { entry: ChartRevision; pinned: boolean; onPins: (pins: string[]) => void }) {
  const { chart, revision } = entry;
  const depthParam = Number(hashParams().get('depth'));
  const actualDepth = Number.isSafeInteger(depthParam) && depthParam > 0 ? depthParam : null;
  const [deck, setDeck] = useState<Deck>('played');
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 2 ** 31));
  const [at, setAt] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const styles = useMemo(() => optionStyles(chart.options, chart.spot), [chart]);
  const fallback = chartDefaultAction(chart.spot);

  const cards = useMemo(() => {
    const mixed = new Set(mixedClasses(chart));
    const pool = ALL_CLASSES.filter((c) => deck === 'all' || (deck === 'mixed' ? mixed.has(c) : (classFrequencies(chart, c)[fallback] ?? 0) < 100));
    const random = seededRandom(seed);
    const order = [...pool];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
  }, [chart, deck, seed, fallback]);

  useEffect(() => {
    try { localStorage.setItem(LAST_KEY, JSON.stringify({ chartId: chart.id, depth: actualDepth })); } catch { /* A convenience only. */ }
  }, [chart.id, actualDepth]);

  const go = (step: number) => {
    setAt((i) => (cards.length ? (i + step + cards.length) % cards.length : 0));
    setRevealed(false);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
      // Enter keeps its usual meaning on a focused button; Space and the arrows always drive the cards.
      if (e.key === 'Enter' && target.tagName === 'BUTTON') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ') {
        e.preventDefault();
        setRevealed((r) => !r);
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        go(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        go(-1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const hand: HandClass | undefined = cards[Math.min(at, cards.length - 1)];
  const example = hand ? classCombos(hand)[0] : null;
  const mix = hand ? classFrequencies(chart, hand) : {};
  const closeness = actualDepth === null ? null : matchCloseness(actualDepth, chart.spot.depth);

  return (
    <div>
      <div className="toolbar">
        <h1>{chart.name} <span className="muted">· rev {revision}</span></h1>
        <span className="spacer" />
        <button type="button" aria-pressed={pinned} onClick={async () => {
          try { onPins(await api.setStudyPin(chart.id, !pinned)); } catch (e) { setStatus(e instanceof Error ? e.message : String(e)); }
        }}>{pinned ? '★ Pinned' : '☆ Pin this spot'}</button>
        <button type="button" onClick={() => navigate(`/charts/${encodeURIComponent(chart.id)}`)}>Open chart</button>
        <button type="button" onClick={() => navigate(`/drill/${encodeURIComponent(chart.id)}`)}>Drill it</button>
      </div>
      {status && <div className="alert error">{status}</div>}
      <p className="muted">{spotLabel(chart.spot)}</p>
      {closeness && (
        <div className={`alert ${closeness === 'approximate' ? 'warning' : 'ok'}`}>
          <span className={`badge ${closeness === 'exact' ? 'badge-dp' : closeness === 'close' ? '' : 'badge-invalid'}`}>
            {closeness === 'exact' ? 'Exact match' : closeness === 'close' ? 'Close match' : 'Large approximation'}</span>{' '}
          {closeness === 'approximate' ? 'This is the closest chart, but it is far from your stack depth. Ranges can change a lot over that gap.'
            : closeness === 'close' ? 'The closest chart is a little away from your stack depth.' : 'The chart matches your stack depth.'}
        </div>
      )}
      <SpotFacts actualDepth={actualDepth} chart={chart.spot} />

      <div className="row wrap filter-chips" role="radiogroup" aria-label="Deck">
        {DECKS.map(([key, label]) => (
          <button key={key} type="button" role="radio" aria-checked={deck === key} className={deck === key ? 'chip on' : 'chip'}
            onClick={() => { setDeck(key); setAt(0); setRevealed(false); }}>{label}</button>
        ))}
        <button type="button" className="quick" onClick={() => { setSeed(Math.floor(Math.random() * 2 ** 31)); setAt(0); setRevealed(false); }}>Shuffle</button>
      </div>

      {!hand ? <p className="muted">No hands in this deck for this chart.</p> : (
        <div className="study-card-layout">
          <section className="panel study-card" aria-live="polite">
            <div className="muted small">Card {at + 1} of {cards.length}</div>
            <div className="study-hand">
              <span className="study-class">{hand}</span>
              {example && <span className="study-example"><CardFace card={example[0]} /><CardFace card={example[1]} /></span>}
            </div>
            {revealed ? (
              <ul className="freq-list">
                {styles.map((s) => (
                  <li key={s.key}><span className="swatch" style={{ background: s.color }} /> {s.label}: <strong>{mix[s.key] ?? 0}%</strong></li>
                ))}
              </ul>
            ) : <p className="study-hidden">What does the chart do? Press <kbd>Space</kbd> to reveal.</p>}
            <div className="row wrap">
              <button type="button" onClick={() => go(-1)} aria-label="Previous card">◀ <kbd>←</kbd></button>
              <button type="button" className="primary" onClick={() => setRevealed((r) => !r)}>{revealed ? 'Hide' : 'Reveal'} <kbd>Space</kbd></button>
              <button type="button" onClick={() => go(1)} aria-label="Next card"><kbd>→</kbd> Next ▶</button>
            </div>
          </section>
          <section className="panel">
            <Legend styles={styles} />
            {revealed ? (
              <RangeGrid label={`${chart.name} range grid`} highlight={hand} cell={(c) => {
                const f = classFrequencies(chart, c);
                return { background: mixBackground(styles, f), text: mixText(styles, f), title: styles.map((s) => `${s.label} ${f[s.key] ?? 0}%`).join(', ') };
              }} />
            ) : <p className="muted small">The grid appears with the answer.</p>}
          </section>
        </div>
      )}
    </div>
  );
}
