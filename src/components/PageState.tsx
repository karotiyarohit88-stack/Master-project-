import React from 'react';
import { AlertCircle, CheckCircle2, Inbox, LoaderCircle } from 'lucide-react';

export type PageStateKind = 'loading' | 'empty' | 'error' | 'success';

const stateCopy: Record<PageStateKind, { title: string; Icon: React.ComponentType<{ className?: string }> }> = {
  loading: { title: 'Loading', Icon: LoaderCircle },
  empty: { title: 'Nothing here yet', Icon: Inbox },
  error: { title: 'Could not load this section', Icon: AlertCircle },
  success: { title: 'Completed', Icon: CheckCircle2 },
};

export const PageState: React.FC<{
  state: PageStateKind;
  title?: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
  className?: string;
}> = ({ state, title, detail, actionLabel, onAction, className = '' }) => {
  const copy = stateCopy[state];
  const Icon = copy.Icon;
  const role = state === 'error' ? 'alert' : state === 'success' ? 'status' : 'status';

  return (
    <section className={`page-state ${className}`} data-state={state} role={role} aria-live={state === 'error' ? 'assertive' : 'polite'}>
      <Icon className={`h-5 w-5 shrink-0 ${state === 'loading' ? 'animate-spin' : ''}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{title || copy.title}</p>
        {detail && <p className="mt-1 text-sm opacity-80">{detail}</p>}
        {actionLabel && onAction && (
          <button type="button" onClick={onAction} className="mt-3 min-h-10 rounded-xl bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2">
            {actionLabel}
          </button>
        )}
      </div>
    </section>
  );
};
