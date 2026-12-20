import { Circle, Square } from 'lucide-react';
import type { AppTab } from '../types/studio';

interface TopBarProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  isRecording: boolean;
  recordingSeconds: number;
  recordingsCount: number;
  onToggleRecording: () => void;
}

function formatDuration(totalSec: number): string {
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function TopBar({
  activeTab,
  onSelectTab,
  isRecording,
  recordingSeconds,
  recordingsCount,
  onToggleRecording,
}: TopBarProps) {
  const navItems: { id: AppTab; label: string }[] = [
    { id: 'studio', label: 'Estudio' },
    { id: 'daw', label: 'Mini DAW' },
    { id: 'wizard', label: 'Asistente Win10' },
    { id: 'streaming', label: 'Transmisión' },
    { id: 'recordings', label: recordingsCount > 0 ? `Grabaciones (${recordingsCount})` : 'Grabaciones' },
    { id: 'diagnostics', label: 'Diagnóstico' },
  ];

  return (
    <header className="h-14 border-b border-slate-800/90 bg-[#0D121B] px-6 flex items-center justify-between gap-8 shrink-0">
      {/* Zone 1: Single-line brand wordmark */}
      <button
        type="button"
        onClick={() => onSelectTab('studio')}
        className="text-lg font-semibold tracking-tight text-slate-50 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
      >
        Kadro Studio
      </button>

      {/* Zone 2: Clean single-line navigation links */}
      <nav aria-label="Navegación principal" className="flex items-center gap-6 overflow-x-auto">
        {navItems.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`relative py-4 text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-sm ${
                isActive
                  ? 'text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {item.label}
              {isActive && (
                <span
                  aria-hidden="true"
                  className="absolute inset-x-0 bottom-0 h-0.5 bg-blue-500"
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: 1 primary action */}
      <div className="shrink-0">
        <button
          type="button"
          onClick={onToggleRecording}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0D121B] ${
            isRecording
              ? 'bg-red-600 hover:bg-red-500 text-white focus-visible:ring-red-500'
              : 'bg-blue-600 hover:bg-blue-500 text-white focus-visible:ring-blue-500'
          }`}
        >
          {isRecording ? (
            <>
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Detener</span>
              <span className="font-mono tabular-nums">{formatDuration(recordingSeconds)}</span>
            </>
          ) : (
            <>
              <Circle className="w-3.5 h-3.5 fill-current" />
              <span>Iniciar grabación</span>
            </>
          )}
        </button>
      </div>
    </header>
  );
}
