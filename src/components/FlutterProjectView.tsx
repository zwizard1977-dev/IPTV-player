import { useState } from 'react';
import JSZip from 'jszip';
import { Check, Copy, Download, FileCode2 } from 'lucide-react';
import { FLUTTER_PROJECT_FILES } from '../utils/flutterGenerator';

export function FlutterProjectView() {
  const [selectedPath, setSelectedPath] = useState(FLUTTER_PROJECT_FILES[0].path);
  const [copied, setCopied] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const activeFile =
    FLUTTER_PROJECT_FILES.find((f) => f.path === selectedPath) ||
    FLUTTER_PROJECT_FILES[0];

  const handleCopyFile = () => {
    navigator.clipboard.writeText(activeFile.content).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const handleDownloadZip = async () => {
    setDownloading(true);
    try {
      const zip = new JSZip();
      for (const file of FLUTTER_PROJECT_FILES) {
        zip.file(file.path, file.content);
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'streamvault_iptv_flutter.zip';
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#121824] border border-slate-800 rounded-xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-100">
            Flutter Projekt & pubspec.yaml Izvoz
          </h2>
          <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
            Isključivo player (bez ugrađenih kanala — za vlastiti Xtream login, M3U URL/datoteku ili Stalker/Ministra portal) s dva playback enginea:{' '}
            <span className="font-mono text-slate-200">ExoPlayer (Media3)</span> za gotovo trenutačni Live TV i{' '}
            <span className="font-mono text-slate-200">libmpv (FFmpeg / media_kit)</span> za najširu kompatibilnost, uz{' '}
            <span className="font-mono text-slate-200">http</span>,{' '}
            <span className="font-mono text-slate-200">file_picker</span>,{' '}
            <span className="font-mono text-slate-200">shared_preferences</span>,{' '}
            <span className="font-mono text-slate-200">xml</span>,{' '}
            <span className="font-mono text-slate-200">encrypt</span> i Firebase Cloud Sync.
          </p>
        </div>

        <button
          type="button"
          disabled={downloading}
          onClick={handleDownloadZip}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" />
          {downloading ? 'Pakiranje ZIP-a...' : 'Preuzmi Flutter Projekt (.zip)'}
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <aside className="lg:col-span-4 bg-[#121824] border border-slate-800 rounded-xl overflow-hidden divide-y divide-slate-800">
          {FLUTTER_PROJECT_FILES.map((file) => {
            const isSelected = file.path === activeFile.path;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => setSelectedPath(file.path)}
                className={`w-full text-left p-4 transition-colors ${
                  isSelected ? 'bg-blue-600/15' : 'hover:bg-slate-800/40'
                }`}
              >
                <div className="flex items-center gap-2">
                  <FileCode2
                    className={`w-4 h-4 shrink-0 ${
                      isSelected ? 'text-blue-400' : 'text-slate-500'
                    }`}
                  />
                  <span
                    className={`text-xs font-mono font-medium truncate ${
                      isSelected ? 'text-blue-300' : 'text-slate-200'
                    }`}
                  >
                    {file.path}
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                  {file.summary}
                </p>
              </button>
            );
          })}
        </aside>

        <section className="lg:col-span-8 bg-[#121824] border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-3">
            <span className="text-xs font-mono text-slate-200 truncate">
              {activeFile.path}
            </span>
            <button
              type="button"
              onClick={handleCopyFile}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#0B0F17] hover:bg-slate-800 border border-slate-700 text-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  Kopirano
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Kopiraj kod
                </>
              )}
            </button>
          </div>
          <pre className="p-5 text-xs font-mono text-slate-200 overflow-x-auto max-h-[680px] leading-relaxed bg-[#080B12]">
            <code>{activeFile.content}</code>
          </pre>
        </section>
      </div>
    </div>
  );
}
