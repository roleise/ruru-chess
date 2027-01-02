/** An error in one page or panel stays there: the rest of Ruru goes on, with whatever is open in it. */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { L } from '../i18n.ts';
import { reportError } from '../store.ts';

interface Props {
  children: ReactNode;
  /** for panels and dialogs over the page: they go away, and a message says why */
  quiet?: boolean;
}

export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Ruru]', error, info.componentStack);
    if (this.props.quiet) reportError(error);
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    if (this.props.quiet) return null;
    return (
      <div className="page-error">
        <div className="page-error-card">
          <AlertTriangle size={24} />
          <h3>{L('Κάτι πήγε στραβά σε αυτή τη σελίδα.', 'Something went wrong on this page.')}</h3>
          <p>{this.state.error.message}</p>
          <button className="primary" onClick={() => this.setState({ error: null })}>
            <RotateCcw size={14} />
            {L('Επανάληψη', 'Retry')}
          </button>
        </div>
      </div>
    );
  }
}
