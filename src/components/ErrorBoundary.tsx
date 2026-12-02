import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'An unexpected error occurred.'
    };
  }

  componentDidCatch(error: Error) {
    console.error('App ErrorBoundary caught:', error);
  }

  render() {
    if (this.state.hasError) {
      let friendly = this.state.message;
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed && parsed.error) {
          friendly = `Database access error (${parsed.operationType || 'read'}): ${parsed.error}`;
        }
      } catch {
        // plain string message
      }

      return (
        <div className="min-h-screen bg-[#FAF5EE] text-[#24140D] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white border border-[#E6D6C3] rounded-3xl p-8 text-center shadow-sm">
            <h1 className="font-display text-2xl font-bold mb-3">Something spilled in the kitchen</h1>
            <p className="text-sm text-[#6B4A38] mb-6 leading-relaxed break-words">{friendly}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="w-full py-3 px-6 rounded-xl bg-[#24140D] text-[#FAF5EE] font-semibold text-sm hover:bg-[#3A2218] transition-colors"
            >
              Reload Café App
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
