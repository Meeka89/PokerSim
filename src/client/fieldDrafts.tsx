import { createContext, useContext, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

/** A text field whose typed value is not yet part of the record: still being edited, or rejected. */
export interface FieldDraft {
  label: string;
  /** Why the typed text was rejected, or null while it is valid but not applied yet. */
  error: string | null;
  focus: () => void;
}

type Report = (id: string, draft: FieldDraft | null) => void;
const DraftContext = createContext<Report | null>(null);

/**
 * Tracks fields inside a form whose typed text differs from the saved record. Saving reads the registry at the moment
 * of the click, so a value rejected on blur can never be saved as the field's previous value.
 */
export function useFieldDrafts() {
  const drafts = useRef(new Map<string, FieldDraft>());
  const [, setVersion] = useState(0);
  const report: Report = (id, draft) => {
    const before = drafts.current.get(id);
    if (!draft && !before) return;
    if (draft && before && draft.label === before.label && draft.error === before.error) {
      drafts.current.set(id, draft);
      return;
    }
    if (draft) drafts.current.set(id, draft);
    else drafts.current.delete(id);
    setVersion((v) => v + 1);
  };
  const reportRef = useRef(report);
  reportRef.current = report;
  const stable = useRef<Report>((id, draft) => reportRef.current(id, draft)).current;
  return {
    /** Current drafts, in the order the fields reported them. */
    list: () => [...drafts.current.values()],
    count: drafts.current.size,
    report: stable,
  };
}

/** Collects the drafts of the fields inside it. */
export function DraftScope({ report, children }: { report: Report; children: ReactNode }) {
  return <DraftContext.Provider value={report}>{children}</DraftContext.Provider>;
}

/** Explains the drafts that block a save and focuses the first one, or returns null when there are none. */
export function blockingDrafts(drafts: FieldDraft[]): string | null {
  if (!drafts.length) return null;
  drafts[0].focus();
  const first = drafts[0];
  const more = drafts.length > 1 ? ` (and ${drafts.length - 1} more field${drafts.length > 2 ? 's' : ''})` : '';
  return first.error
    ? `Not saved. ${first.label}: ${first.error}${more}. Correct it, or press Escape in the field to restore the saved value.`
    : `Not saved. ${first.label} has an edit that was not applied${more}. Press Enter to apply it or Escape to restore the saved value.`;
}

/** Reports this field's draft to the surrounding form, if any. */
export function useDraftReport(label: string, text: string, committed: string, error: string | null, input: RefObject<HTMLInputElement | null>) {
  const report = useContext(DraftContext);
  const id = useId();
  const pending = error !== null || text.trim() !== committed.trim();
  useLayoutEffect(() => {
    report?.(id, pending ? { label, error, focus: () => input.current?.focus() } : null);
  }, [report, id, pending, label, error, input]);
  useLayoutEffect(() => () => report?.(id, null), [report, id]);
}
