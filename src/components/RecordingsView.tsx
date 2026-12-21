import { AlertTriangle, Download, Film, FolderDown, HardDrive, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { IncompleteRecordingItem, RecordingItem } from '../types/studio';

interface RecordingsViewProps {
  recordings: RecordingItem[];
  onDeleteRecording: (id: string) => void;
  onGoToStudio: () => void;
  desktopRecordingsDir?: string | null;
  onSaveToFolder?: (id: string) => Promise<{ ok: boolean; message: string }>;
  incompleteRecordings?: IncompleteRecordingItem[];
  onRecoverIncomplete?: (manifestPath: string) => Promise<{ ok: boolean; message: string }>;
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSec(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function RecordingsView({
  recordings,
  onDeleteRecording,
  onGoToStudio,
  desktopRecordingsDir = null,
  onSaveToFolder,
  incompleteRecordings = [],
  onRecoverIncomplete,
}: RecordingsViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(
    recordings[0]?.id || null
  );
  const [savingId, setSavingId] = useState<string | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [recoveringPath, setRecoveringPath] = useState<string | null>(null);
  const [recoverFeedback, setRecoverFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  const activeItem =
    recordings.find((r) => r.id === selectedId) || recordings[0] || null;

  const handleSave = async (id: string) => {
    if (!onSaveToFolder) return;
    setSavingId(id);
    setSaveFeedback(null);
    const result = await onSaveToFolder(id);
    setSaveFeedback(result);
    setSavingId(null);
  };

  const handleRecover = async (manifestPath: string) => {
    if (!onRecoverIncomplete) return;
    setRecoveringPath(manifestPath);
    setRecoverFeedback(null);
    const result = await onRecoverIncomplete(manifestPath);
    setRecoverFeedback(result);
    setRecoveringPath(null);
  };

  return (
    <div className="flex-1 overflow-y-auto px-6 py-8">
      <div className="max-w-6xl mx-auto space-y-6">
        <div className="flex items-end justify-between gap-4 border-b border-slate-800/80 pb-5">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-white">
              Grabaciones de la sesión
            </h1>
            <p className="mt-1.5 text-sm text-slate-400">
              Reproduce tus capturas al instante o descárgalas directamente en tu carpeta de Windows 10.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoToStudio}
            className="px-4 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            Volver al estudio
          </button>
        </div>

        {recordings.length === 0 ? (
          <div className="border border-slate-800/90 bg-[#0E131D] rounded-lg p-12 text-center space-y-4">
            <div className="w-10 h-10 rounded-md bg-slate-800/80 border border-slate-700 flex items-center justify-center mx-auto text-slate-400">
              <Film className="w-5 h-5" />
            </div>
            <div className="space-y-1 max-w-md mx-auto">
              <h2 className="text-base font-semibold text-slate-100">
                Aún no hay grabaciones guardadas
              </h2>
              <p className="text-xs text-slate-400 leading-relaxed">
                Captura tu pantalla o cámara en el estudio y pulsa «Iniciar grabación» en la barra superior para generar tu primer archivo de video.
              </p>
            </div>
            <button
              type="button"
              onClick={onGoToStudio}
              className="px-4 py-2 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors"
            >
              Ir al estudio en vivo
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[1.35fr_0.65fr] gap-6 items-start">
            {/* Video Preview Player */}
            <div className="bg-[#0E131D] border border-slate-800/90 rounded-lg overflow-hidden">
              {activeItem && (
                <>
                  {activeItem.url ? (
                    <div className="bg-black aspect-video">
                      <video
                        key={activeItem.url}
                        src={activeItem.url}
                        controls
                        className="w-full h-full object-contain"
                      />
                    </div>
                  ) : (
                    <div className="bg-[#090D14] aspect-video flex flex-col items-center justify-center p-6 text-center space-y-2">
                      <HardDrive className="w-8 h-8 text-emerald-400" />
                      <div className="text-sm font-semibold text-slate-100">
                        Guardado progresivo directamente en disco
                      </div>
                      <p className="text-xs text-slate-400 font-mono break-all max-w-lg">
                        {activeItem.savedPath || activeItem.filename}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        No se mantuvo una copia completa en RAM para proteger la memoria del equipo.
                      </p>
                    </div>
                  )}
                  <div className="p-4 flex flex-wrap items-center justify-between gap-4 border-t border-slate-800/80">
                    <div>
                      <h2 className="text-sm font-semibold text-white">
                        {activeItem.filename}
                      </h2>
                      <div className="mt-1 flex items-center gap-2 text-xs text-slate-400 font-mono tabular-nums">
                        <span>{activeItem.width}×{activeItem.height}</span>
                        <span aria-hidden="true">·</span>
                        <span>{activeItem.fps} fps</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatSec(activeItem.durationSec)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatSize(activeItem.blobSize)}</span>
                      </div>
                      {activeItem.warning && (
                        <p className="mt-1 text-[11px] text-amber-300">{activeItem.warning}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {onSaveToFolder && activeItem.url && (
                        <button
                          type="button"
                          onClick={() => void handleSave(activeItem.id)}
                          disabled={savingId === activeItem.id}
                          title={desktopRecordingsDir || 'Guardar en carpeta configurada'}
                          className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 rounded-md transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
                        >
                          <FolderDown className="w-3.5 h-3.5" />
                          <span>
                            {savingId === activeItem.id ? 'Guardando...' : 'Guardar en carpeta'}
                          </span>
                        </button>
                      )}
                      {activeItem.url && (
                        <a
                          href={activeItem.url}
                          download={activeItem.filename}
                          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white rounded-md transition-colors whitespace-nowrap shrink-0"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Descargar video</span>
                        </a>
                      )}
                    </div>
                  </div>
                  {saveFeedback && (
                    <div
                      className={`px-4 py-2.5 text-xs border-t border-slate-800/80 font-mono break-all ${
                        saveFeedback.ok ? 'text-emerald-300 bg-emerald-950/20' : 'text-amber-300 bg-amber-950/20'
                      }`}
                    >
                      {saveFeedback.message}
                    </div>
                  )}
                </>
              )}
            </div>

            {/* List of recordings */}
            <div className="border border-slate-800/90 bg-[#0E131D] rounded-lg divide-y divide-slate-800/80">
              <div className="px-4 py-3 text-xs font-semibold text-slate-300">
                Archivos capturados ({recordings.length})
              </div>
              {recordings.map((rec) => {
                const isActive = activeItem?.id === rec.id;
                return (
                  <div
                    key={rec.id}
                    className={`p-3.5 flex items-center justify-between gap-3 transition-colors ${
                      isActive ? 'bg-blue-600/10' : 'hover:bg-slate-800/40'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedId(rec.id)}
                      className="flex-1 text-left min-w-0"
                    >
                      <div className="text-xs font-medium text-slate-100 truncate">
                        {rec.filename}
                      </div>
                      <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-400 font-mono tabular-nums">
                        <span>{formatSec(rec.durationSec)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatSize(rec.blobSize)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{rec.createdAt}</span>
                      </div>
                    </button>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {rec.url && (
                        <a
                          href={rec.url}
                          download={rec.filename}
                          aria-label={`Descargar ${rec.filename}`}
                          className="p-1.5 text-slate-300 hover:text-white bg-slate-800/70 rounded"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteRecording(rec.id)}
                        aria-label={`Eliminar ${rec.filename}`}
                        className="p-1.5 text-slate-400 hover:text-red-400 bg-slate-800/70 rounded"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {incompleteRecordings.length > 0 && onRecoverIncomplete && (
          <section className="border border-amber-700/50 bg-amber-950/15 rounded-lg p-5 space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>Grabaciones incompletas detectadas ({incompleteRecordings.length})</span>
            </div>
            <div className="divide-y divide-amber-800/30">
              {incompleteRecordings.map((inc) => (
                <div key={inc.manifestPath} className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-mono text-slate-200 truncate">{inc.partPath}</div>
                    <div className="text-[11px] text-slate-400 font-mono">
                      {formatSize(inc.sizeBytes)} · {inc.container.toUpperCase()} · estado: {inc.state}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleRecover(inc.manifestPath)}
                    disabled={recoveringPath === inc.manifestPath}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-200 rounded-md whitespace-nowrap disabled:opacity-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{recoveringPath === inc.manifestPath ? 'Recuperando...' : 'Recuperar (.mkv)'}</span>
                  </button>
                </div>
              ))}
            </div>
            {recoverFeedback && (
              <p className={`text-xs font-mono break-all ${recoverFeedback.ok ? 'text-emerald-300' : 'text-red-300'}`}>
                {recoverFeedback.message}
              </p>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
