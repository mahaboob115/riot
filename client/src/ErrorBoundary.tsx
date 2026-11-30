import { Component, type ReactNode } from 'react';

export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error('UI crashed:', error);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="h-full grid place-items-center p-6">
        <div className="max-w-lg space-y-3">
          <h1 className="text-lg font-semibold">Something went wrong</h1>
          <pre className="whitespace-pre-wrap text-sm text-red-300 bg-neutral-900 p-3 rounded">{String(this.state.error.stack ?? this.state.error)}</pre>
          <button className="rounded bg-emerald-600 px-4 py-2" onClick={() => this.setState({ error: null })}>Try again</button>
        </div>
      </div>
    );
  }
}
