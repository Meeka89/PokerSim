import { useEffect, useMemo, useState } from 'react';
import { cardLabel } from '../engine/cards.ts';
import { formatBB, stakesLabel } from '../engine/money.ts';
import { replayHand } from '../engine/replay.ts';
import { decisionSpot } from '../engine/practiceReview.ts';
import { decisionAndResult, decisionQuality } from '../engine/decisionVerdict.ts';
import { outcomeSummary } from '../engine/showdown.ts';
import { traitsLabel } from '../engine/opponents.ts';
import { OPPONENT_LABEL } from '../engine/sim.ts';
import type { HandAction, HandRecord, PracticeDecisionReview, Reconsideration } from '../engine/types.ts';
import { api, type HandSummary } from './api.ts';
import { navigate } from './App.tsx';
import { Table } from './components/Table.tsx';
import { Decision, PracticeFeedback } from './components/PracticeFeedback.tsx';
import { HeroActions } from './components/HeroActions.tsx';
import { CopyHandButton } from './components/CopyHandButton.tsx';
import { decisionFacts, fmtFor } from './format.ts';

export function ReplayView({ handId }: { handId: string }) {
  const [hand, setHand] = useState<HandRecord | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [reveal, setReveal] = useState(false);
  const [practice, setPractice] = useState<HandSummary[]>([]);
  const [computed, setComputed] = useState<{ reviews: PracticeDecisionReview[]; revision: number } | null>(null);
  const [reviewError, setReviewError] = useState('');
  const [attempts, setAttempts] = useState<Reconsideration[] | null>(null);
  /** The hero's action index being chosen again; everything from it on stays hidden until the choice is saved. */
  const [blindAt, setBlindAt] = useState<number | null>(null);
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.getHand(handId).then(
      (r) => {
        setHand(r.hand);
        setRevision(r.revision);
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
    // Practice hands that started from a decision in this hand.
    api.listHands().then((list) => setPractice(list.filter((h) => h.sourceHandId === handId)), () => setPractice([]));
    api.getHandDecisionReviews(handId).then(setComputed, (e: Error) => setReviewError(e.message));
    api.listReconsiderations(handId).then(setAttempts, () => setAttempts([]));
    setOpened(false);
    setBlindAt(null);
  }, [handId]);

  const rep = useMemo(() => (hand ? replayHand(hand, fmtFor(hand.settings)) : null), [hand]);
  const frames = rep?.frames ?? [];
  const last = frames.length - 1;

  /** The step where the hero faces the action at this index (the last step when it was not recorded). */
  const frameBefore = (actionIndex: number) => {
    const at = frames.findIndex((f) => f.actionIndex === actionIndex);
    return at > 0 ? at - 1 : last;
  };
  const decisionFrame = useMemo(() => {
    if (!hand || hand.decisionPoint === null || !rep) return null;
    const at = frames.findIndex((f) => f.actionIndex === hand.decisionPoint);
    return at > 0 ? at - 1 : last;
  }, [hand, rep, frames, last]);

  // Open at the requested action, otherwise at the marked decision. A logged hand not yet reconsidered at its marked
  // decision opens with the rest of the hand hidden, so the player chooses again before seeing what happened.
  useEffect(() => {
    if (opened || !hand || !rep || attempts === null) return;
    setOpened(true);
    const target = new URLSearchParams(location.hash.split('?')[1]).get('action');
    if (target !== null && /^\d+$/.test(target)) {
      const actionFrame = rep.frames.findIndex((frame) => frame.actionIndex === Number(target));
      if (actionFrame > 0) setIndex(actionFrame - 1);
      return;
    }
    if (decisionFrame === null || hand.decisionPoint === null) return;
    setIndex(decisionFrame);
    const tried = attempts.some((a) => a.actionIndex === hand.decisionPoint && a.handRevision === revision);
    if (hand.origin.kind === 'real' && !tried && decisionSpot(hand, hand.decisionPoint)) setBlindAt(hand.decisionPoint);
  }, [opened, hand, rep, attempts, decisionFrame, revision]);

  const blindFrame = blindAt === null ? null : frameBefore(blindAt);
  const limit = blindFrame ?? last;
  const spot = useMemo(() => (hand && blindAt !== null ? decisionSpot(hand, blindAt) : null), [hand, blindAt]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if (limit < 0) return;
      if (e.key === 'ArrowRight') setIndex((i) => Math.min(limit, i + 1));
      else if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1));
      else if (e.key === 'Home') setIndex(0);
      else if (e.key === 'End') setIndex(limit);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [limit]);

  if (error) return <div className="alert error">Could not load hand: {error}</div>;
  if (!hand || !rep) return <p>Loading…</p>;
  if (!rep.frames.length) {
    return (
      <div>
        <div className="alert error">This hand's setup is incomplete: {rep.setupErrors.join('; ')}</div>
        <button type="button" onClick={() => navigate(`/hand/${hand.id}/edit`)}>Edit hand</button>
      </div>
    );
  }

  const frame = frames[Math.max(0, Math.min(index, limit))];
  const settings = hand.settings;
  const bb = settings.blinds.bb;
  const blind = blindAt !== null;
  const atEnd = !blind && index >= last;
  const atLimit = index >= limit;
  const showdown = frame.state.phase === 'showdown';
  const invalid = rep.actions.find((a) => a.status !== 'ok');
  const origin = hand.origin.kind === 'simulated' ? hand.origin : null;
  const opponentChart = frame.actionIndex === null ? undefined : origin?.opponentChartActions?.find((entry) => entry.actionIndex === frame.actionIndex);
  const random = origin?.start.kind === 'fresh' ? origin.start.random : undefined;
  const tournament = origin?.start.kind === 'tournament' ? origin.start : null;
  // The index of the next action at this step: it is the hero's decision when the hero is to act.
  const nextAction = frames.slice(0, index + 1).filter((f) => f.kind === 'action').length;
  const heroToAct = frame.legal?.seat === hand.heroSeat;
  const fmt = fmtFor(settings);
  const outcome = rep.outcome;
  const heroNet = outcome?.net?.[hand.heroSeat] ?? null;
  const reviews = computed?.revision === revision ? computed.reviews : (hand.decisionReviews ?? []).filter((review) => review.kind);
  const shownReviews = reviews.filter((review) => review.actionIndex < nextAction && (blindAt === null || review.actionIndex < blindAt));
  const canReconsider = !blind && heroToAct && !!decisionSpot(hand, nextAction);

  const choose = async (action: HandAction): Promise<string | null> => {
    if (blindAt === null) return 'Nothing to choose';
    setBusy(true);
    try {
      const saved = await api.saveReconsideration(hand.id, crypto.randomUUID(), { revision, actionIndex: blindAt, action });
      setAttempts((list) => [saved, ...(list ?? [])]);
      setBlindAt(null);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="replay">
      <div className="toolbar">
        <h1>
          {hand.label || 'Hand replay'} <span className="muted">· {stakesLabel(settings)} · {hand.playedAt ?? 'date unknown'} · rev {revision}</span>
        </h1>
        <span className="spacer" />
        {!blind && <CopyHandButton id={hand.id} hand={hand} reviews={computed?.revision === revision ? computed.reviews : undefined} />}
        {!tournament && <button type="button" onClick={() => navigate(`/hand/${hand.id}/edit`)}>Edit hand</button>}
      </div>
      {origin && (
        <div className="alert decision">
          Practice hand vs {origin.opponents.map((o) => {
            const lean = traitsLabel(o.type, o.traits);
            return `${rep.positions[o.seat]} ${OPPONENT_LABEL[o.type]}${lean ? `, ${lean}` : ''} (rev ${o.profileRevision})`;
          }).join(', ')}.{' '}
          {origin.start.kind === 'hand' && <>Started from <a href={`#/hand/${origin.start.sourceHandId}`}>the logged hand</a> at action {origin.start.sourceActionIndex + 1}. </>}
          {origin.start.kind === 'chart' && <>Started from a chart spot (revision {origin.start.chartRevision}). </>}
          {origin.start.kind === 'fresh' && (random ? <>A random {settings.game.type} deal. </> : <>A fresh deal. </>)}
          {tournament ? <a href={`#/play/tournaments/${tournament.tournamentId}`}>Back to tournament</a>
            : <a href={origin.start.kind === 'hand' ? `#/play?hand=${origin.start.sourceHandId}&action=${origin.start.sourceActionIndex}&cards=${origin.start.opponentCards ?? 'shown'}`
            : origin.start.kind === 'chart' ? `#/play?chart=${origin.start.chartId}`
            : random ? `#/play?random=${settings.game.type}&type=${random.opponents}` : '#/play'}>
            {random ? `Deal another random ${settings.game.type} hand` : 'Play this spot again'}
          </a>}
        </div>
      )}
      <div className="replay-grid">
        <div>
          <Table state={frame.state} settings={settings} buttonSeat={hand.buttonSeat} deadButton={hand.vacantPositions?.deadButton} heroSeat={hand.heroSeat} board={hand.board} boardVisible={frame.boardVisible}
            holeCards={hand.holeCards} revealOpponents={!blind && (reveal || showdown)} pots={frame.pots} potTotal={frame.potTotal}
            motion={{ id: hand.id, step: index }} awards={atEnd ? outcome?.won : null} />
          <div className="replay-controls">
            <button type="button" onClick={() => setIndex(0)} disabled={index === 0} aria-label="First step">⏮</button>
            <button type="button" onClick={() => setIndex(index - 1)} disabled={index === 0} aria-label="Previous step">◀ Back</button>
            <span className="step-count">Step {index + 1} of {frames.length}</span>
            <button type="button" onClick={() => setIndex(index + 1)} disabled={atLimit} aria-label="Next step">Next ▶</button>
            <button type="button" onClick={() => setIndex(limit)} disabled={atLimit} aria-label="Last step">⏭</button>
            {decisionFrame !== null && decisionFrame <= limit && <button type="button" className="decision-btn" onClick={() => setIndex(decisionFrame)}>◆ Go to decision point</button>}
            {!blind && <label className="inline">
              <input type="checkbox" checked={reveal} onChange={(e) => setReveal(e.target.checked)} /> Show recorded opponent cards
            </label>}
          </div>
          <p className="muted small">{blind ? 'The rest of the hand is hidden until you choose again.' : 'Arrow keys step through the hand. Board cards appear only when their street is dealt.'}</p>
        </div>
        <div>
          <section className="panel">
            <h2>{frame.label}</h2>
            {opponentChart && <p className="muted small">{opponentChart.chartName} · chart rev {opponentChart.chartRevision}
              {opponentChart.referenceTableSize ? ` · ${opponentChart.referenceTableSize}-max reference for ${settings.tableSize} players` : ''}
              {opponentChart.depthDifference ? ` · chart ${formatBB(Math.abs(opponentChart.depthDifference))} ${opponentChart.depthDifference < 0 ? 'deeper' : 'shallower'} than effective stack` : ''}
            </p>}
            {index === decisionFrame && <div className="alert decision">◆ Decision point: the hero acts here.</div>}
            {heroToAct && !blind && (
              <div className="row wrap">
                {canReconsider && <button type="button" onClick={() => setBlindAt(nextAction)}>◆ Choose again with the rest hidden</button>}
                <button type="button" onClick={() => navigate(`/play?hand=${hand.id}&action=${nextAction}`)}>▶ Practice from here vs simulated opponents</button>
              </div>
            )}
            {blind && index < limit && <p className="muted small">Step forward to the decision to choose again.</p>}
            {atEnd && outcome && (
              <div className={`alert ${outcome.unresolved ? 'warning' : 'ok'}`}>
                {outcomeSummary(outcome, rep.positions, fmt)}.
                {heroNet !== null && <> Hero {heroNet >= 0 ? 'won' : 'lost'} {formatBB(Math.abs(heroNet), bb)}.</>}
                {outcome.kind === 'showdown' && !outcome.unresolved && (
                  <ul className="small">
                    {Object.entries(outcome.hands).map(([seat, v]) => (
                      <li key={seat}>{rep.positions[Number(seat)]}: {(hand.holeCards[seat] ?? []).map((c) => cardLabel(c)).join(' ')} — {v.label}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {blind && index === blindFrame ? null : frame.legal ? (
              <div className="facts">
                {decisionFacts(frame.state, frame.legal, settings, frame.potTotal).map((f) => (
                  <div key={f.label} className="fact"><span className="fact-label">{f.label}</span><span className="fact-value">{f.value}</span></div>
                ))}
              </div>
            ) : (
              <p className="muted">No one to act.</p>
            )}
            {atEnd && rep.unrecordedRemainder && !invalid && (
              <div className="alert warning">The recording stops here. The rest of the hand was not recorded.</div>
            )}
            {invalid && atEnd && (
              <div className="alert error">Replay stops before action {invalid.index + 1}: {rep.actions[invalid.index].message}</div>
            )}
          </section>
          {blind && spot && index === blindFrame && <>
            <div className="alert decision">
              <strong>Choose again before seeing what happened.</strong> The rest of the hand, the result and the review stay hidden until you choose.
              Your choice is saved and graded next to the recorded one, with the same references and only what you knew here.{' '}
              <button type="button" className="link-button" onClick={() => setBlindAt(null)}>Skip and show the hand</button>
            </div>
            <HeroActions hand={spot.spot} replay={spot.before} legal={spot.before.next!} onAct={choose} busy={busy} />
          </>}
          {!blind && attempts && attempts.length > 0 && <Reconsiderations attempts={attempts} revision={revision} heroNet={heroNet} />}
          {reviewError && <p className="muted small">Could not load a full decision review. {reviewError}</p>}
          <PracticeFeedback reviews={shownReviews} />
          {atEnd && shownReviews.length > 0 && <DecisionAndResult hand={hand} reviews={shownReviews} heroNet={heroNet} />}
          <section className="panel">
            <h2>Hand history</h2>
            <ol className="frame-list">
              {frames.slice(0, index + 1).map((f, i) => (
                <li key={i} className={`${i === index ? 'current' : ''} kind-${f.kind} ${i === decisionFrame ? 'is-decision' : ''}`}>
                  <button type="button" onClick={() => setIndex(i)}>
                    {i === decisionFrame && '◆ '}
                    {f.label}
                    <span className="muted"> · pot {formatBB(f.potTotal, settings.blinds.bb)}</span>
                  </button>
                </li>
              ))}
              {atEnd && rep.unrecordedRemainder && <li className="unrecorded">… later play not recorded</li>}
            </ol>
          </section>
          {!blind && practice.length > 0 && (
            <section className="panel">
              <h2>Practice from this hand</h2>
              <ul>
                {practice.map((p) => (
                  <li key={p.id}>
                    <a href={`#/hand/${p.id}`}>{p.label}</a> <span className="muted">· {p.playedAt} · vs {p.opponentTypes.join(', ')}</span>
                    {p.heroNet !== null && <span className={p.heroNet >= 0 ? 'status-complete' : 'status-invalid'}> {p.heroNet >= 0 ? '+' : '−'}{formatBB(Math.abs(p.heroNet), p.bigBlind)}</span>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {atEnd && hand.notes && (
            <section className="panel"><h2>Notes</h2><p className="notes">{hand.notes}</p></section>
          )}
        </div>
      </div>
    </div>
  );
}

/** Each decision's verdict next to the hand's result, so a supported decision that lost reads differently from a mistake. */
function DecisionAndResult({ hand, reviews, heroNet }: { hand: HandRecord; reviews: PracticeDecisionReview[]; heroNet: number | null }) {
  const graded = reviews.map((review) => ({ review, quality: decisionQuality(review, hand.actions[review.actionIndex]) }));
  const withVerdict = graded.filter(({ quality }) => quality !== 'ungraded');
  const without = graded.length - withVerdict.length;
  return (
    <section className="panel">
      <h2>Decision and result</h2>
      <p className="muted small">Verdicts use only what you knew at each decision. The result is the hand's outcome{heroNet === null ? ', which was not recorded' : ''}.
        {without > 0 && ` ${without} ${without === 1 ? 'decision has' : 'decisions have'} no verdict: no chart or call estimate covers ${without === 1 ? 'it' : 'them'}.`}</p>
      {withVerdict.length === 0 && <p className="small">No decision in this hand has a verdict, so the result says nothing about how it was played.</p>}
      {withVerdict.map(({ review, quality }) => {
        const verdict = decisionAndResult(quality, heroNet, review.kind);
        return (
          <div key={review.actionIndex} className={`alert ${verdict.tone}`}>
            <strong>{review.street[0].toUpperCase() + review.street.slice(1)} · {review.chosen}: {verdict.title}</strong>
            <div className="small">{verdict.detail}</div>
          </div>
        );
      })}
    </section>
  );
}

/** Second tries at this hand's decisions, newest first, each beside what was recorded and graded the same way. */
function Reconsiderations({ attempts, revision, heroNet }: { attempts: Reconsideration[]; revision: number; heroNet: number | null }) {
  return (
    <section className="panel">
      <h2>Your second tries <span className="muted">· {attempts.length}</span></h2>
      {attempts.map((attempt, i) => {
        const same = attempt.recorded && attempt.recorded.type === attempt.action.type && attempt.recorded.to === attempt.action.to;
        const recorded = attempt.recordedReview && decisionAndResult(decisionQuality(attempt.recordedReview, attempt.recorded ?? undefined), heroNet, attempt.recordedReview.kind);
        const fresh = decisionAndResult(decisionQuality(attempt.review, attempt.action), null, attempt.review.kind);
        return (
          <details key={attempt.id} open={i === 0} className="compact-details">
            <summary>
              Action {attempt.actionIndex + 1} · {attempt.review.street} · {new Date(attempt.savedAt).toLocaleString()}
              {' '}· {same ? 'same choice as recorded' : attempt.recorded ? 'a different choice' : 'no recorded action'}
            </summary>
            {attempt.handRevision !== revision && <p className="muted small">Made on revision {attempt.handRevision}. The hand has been edited since.</p>}
            <div className="reconsider-compare">
              <div>
                <h3 className="street-heading">Your second try: {fresh.title}</h3>
                <Decision review={attempt.review} />
              </div>
              <div>
                <h3 className="street-heading">What you did{recorded ? `: ${recorded.title}` : ''}</h3>
                {attempt.recordedReview ? <><Decision review={attempt.recordedReview} /><p className="small">{recorded!.detail}</p></>
                  : <p className="muted small">The hand records no hero action here.</p>}
              </div>
            </div>
          </details>
        );
      })}
    </section>
  );
}
