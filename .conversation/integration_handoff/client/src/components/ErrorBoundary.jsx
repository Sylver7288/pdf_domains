import { Component } from 'react';
import { TriangleAlert } from 'lucide-react';

// A crash inside one screen should never leave the visitor with a blank page.
export class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('UI error:', error, info?.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="auth-wrap">
        <div className="card auth-card center">
          <TriangleAlert size={40} style={{ margin: '0 auto 12px', color: 'var(--warning)' }} />
          <h1 style={{ fontSize: '1.5rem' }}>Something went wrong</h1>
          <p className="sub">This page ran into a problem. Reloading usually fixes it.</p>
          <div className="row" style={{ justifyContent: 'center' }}>
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>Reload page</button>
            <a className="btn btn-secondary" href="/">Go home</a>
          </div>
        </div>
      </div>
    );
  }
}
