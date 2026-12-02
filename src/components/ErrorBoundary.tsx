import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'Došlo je do neočekivane pogreške u aplikaciji.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="min-h-screen bg-[#0B0F17] text-slate-100 flex items-center justify-center p-6"
          style={{ backgroundColor: '#0B0F17', color: '#F1F5F9', minHeight: '100vh' }}
        >
          <div
            className="max-w-lg w-full bg-[#121824] border border-slate-800 rounded-xl p-6 space-y-4"
            style={{ backgroundColor: '#121824', borderColor: '#1E293B' }}
          >
            <div className="flex items-center gap-3 text-red-400">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <h2 className="text-lg font-semibold text-slate-100">
                Greška u izvođenju aplikacije
              </h2>
            </div>
            <p className="text-sm text-slate-300 leading-relaxed break-words">
              {this.state.message}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-4 h-4" />
                Ponovno učitaj aplikaciju
              </button>
              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.removeItem('sv_iptv_channels_v1');
                    localStorage.removeItem('sv_iptv_epg_v1');
                    localStorage.removeItem('sv_iptv_last_live_channel_v1');
                  } catch {
                    // ignore storage errors
                  }
                  window.location.reload();
                }}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                Očisti predmemoriju i pokreni
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
