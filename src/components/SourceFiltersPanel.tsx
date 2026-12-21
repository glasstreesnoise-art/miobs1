import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Eye,
  EyeOff,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
} from 'lucide-react';
import type { VideoFilterInstance, VideoFilterType } from '../types/studio';
import {
  createFilterInstance,
  duplicateFilterInstance,
  moveFilterInstance,
  parseCubeLut,
  removeFilterInstance,
  resetFilterInstance,
  toggleFilterEnabled,
  updateFilterParams,
  validateStoredLutData,
  VIDEO_FILTER_LIST,
  VIDEO_FILTER_REGISTRY,
} from '../utils/videoFilters';

interface SourceFiltersPanelProps {
  sourceId: string;
  filters: VideoFilterInstance[];
  onChangeFilters: (next: VideoFilterInstance[]) => void;
}

const COST_BADGE: Record<'low' | 'medium' | 'high', { label: string; className: string }> = {
  low: { label: 'Bajo', className: 'text-emerald-400' },
  medium: { label: 'Medio', className: 'text-amber-400' },
  high: { label: 'Alto', className: 'text-red-400' },
};

export function SourceFiltersPanel({
  sourceId,
  filters,
  onChangeFilters,
}: SourceFiltersPanelProps) {
  const [selectedFilterId, setSelectedFilterId] = useState<string | null>(
    filters[0]?.id ?? null
  );
  const [pendingType, setPendingType] = useState<VideoFilterType>('gaussian_blur');
  const [lutMessage, setLutMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    null
  );
  const cubeInputRef = useRef<HTMLInputElement | null>(null);

  // Keep selected filter synced when switching source or deleting filter
  useEffect(() => {
    setLutMessage(null);
    if (filters.length === 0) {
      setSelectedFilterId(null);
      return;
    }
    if (!selectedFilterId || !filters.some((f) => f.id === selectedFilterId)) {
      setSelectedFilterId(filters[0].id);
    }
  }, [sourceId, filters, selectedFilterId]);

  const activeCount = filters.filter((f) => f.enabled).length;
  const selectedFilter = filters.find((f) => f.id === selectedFilterId) ?? null;

  const handleAdd = () => {
    const created = createFilterInstance(pendingType);
    const next = [...filters, created];
    onChangeFilters(next);
    setSelectedFilterId(created.id);
    setLutMessage(null);
  };

  const handleImportCube = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedFilter || selectedFilter.type !== 'lut_grading') return;
    setLutMessage(null);

    if (!file.name.toLowerCase().endsWith('.cube')) {
      setLutMessage({ kind: 'error', text: 'Selecciona un archivo con extensión .cube.' });
      return;
    }

    try {
      const text = await file.text();
      const parsed = parseCubeLut(text, file.name);
      const next = updateFilterParams(filters, selectedFilter.id, {
        preset: 'custom',
        lutName: parsed.title,
        lutSize: parsed.size,
        lutDataB64: parsed.dataB64,
      });
      onChangeFilters(next);
      const note =
        parsed.originalSize > parsed.size
          ? ` (reescalada de ${parsed.originalSize}³ a ${parsed.size}³ para ahorro de RAM)`
          : ` (${parsed.size}³)`;
      setLutMessage({
        kind: 'ok',
        text: `LUT cargada: ${parsed.title}${note}`,
      });
    } catch (err) {
      setLutMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'No se pudo leer el archivo .cube.',
      });
    }
  };

  return (
    <div className="space-y-3 border-t border-slate-800/80 pt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-200">
          Filtros ({activeCount}/{filters.length})
        </span>
        {filters.length > 0 && (
          <span className="text-[10px] text-slate-500">Orden: arriba → abajo</span>
        )}
      </div>

      {/* Add filter selector */}
      <div className="flex items-center gap-1.5">
        <select
          value={pendingType}
          onChange={(e) => setPendingType(e.target.value as VideoFilterType)}
          aria-label="Seleccionar filtro a agregar"
          className="flex-1 min-w-0 px-2 py-1 text-xs bg-[#090D14] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
        >
          {VIDEO_FILTER_LIST.map((def) => (
            <option key={def.type} value={def.type}>
              {def.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={handleAdd}
          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white rounded shrink-0 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Agregar</span>
        </button>
      </div>

      {/* Deterministic filter chain list */}
      {filters.length === 0 ? (
        <p className="text-[11px] text-slate-500 leading-relaxed">
          Sin filtros activos en esta fuente. Los filtros desactivados o ausentes no consumen CPU.
        </p>
      ) : (
        <div className="space-y-1 max-h-40 overflow-y-auto pr-0.5">
          {filters.map((flt, idx) => {
            const isSel = flt.id === selectedFilterId;
            return (
              <div
                key={flt.id}
                onClick={() => {
                  setSelectedFilterId(flt.id);
                  setLutMessage(null);
                }}
                className={`flex items-center justify-between gap-1 px-2 py-1 rounded text-xs cursor-pointer border transition-colors ${
                  isSel
                    ? 'bg-blue-600/15 border-blue-500/45 text-white'
                    : 'bg-[#090D14]/60 border-slate-800/80 text-slate-300 hover:bg-slate-800/60'
                }`}
              >
                <div className={`min-w-0 flex-1 ${!flt.enabled ? 'opacity-50' : ''}`}>
                  <span className="truncate block text-[11px] font-medium">{flt.name}</span>
                </div>

                <div
                  className="flex items-center gap-0.5 shrink-0"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => onChangeFilters(toggleFilterEnabled(filters, flt.id))}
                    aria-label={flt.enabled ? `Desactivar ${flt.name}` : `Activar ${flt.name}`}
                    title={flt.enabled ? 'Desactivar filtro' : 'Activar filtro'}
                    className={`p-0.5 rounded hover:bg-slate-700/60 ${
                      flt.enabled ? 'text-emerald-400' : 'text-slate-500'
                    }`}
                  >
                    {flt.enabled ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeFilters(moveFilterInstance(filters, flt.id, -1))}
                    disabled={idx === 0}
                    aria-label={`Subir ${flt.name}`}
                    title="Subir en la cadena"
                    className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-slate-700/60 disabled:opacity-25"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeFilters(moveFilterInstance(filters, flt.id, 1))}
                    disabled={idx === filters.length - 1}
                    aria-label={`Bajar ${flt.name}`}
                    title="Bajar en la cadena"
                    className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-slate-700/60 disabled:opacity-25"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = duplicateFilterInstance(filters, flt.id);
                      onChangeFilters(next);
                      setSelectedFilterId(next[idx + 1]?.id ?? flt.id);
                    }}
                    aria-label={`Duplicar ${flt.name}`}
                    title="Duplicar filtro"
                    className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-slate-700/60"
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeFilters(removeFilterInstance(filters, flt.id))}
                    aria-label={`Eliminar ${flt.name}`}
                    title="Eliminar filtro"
                    className="p-0.5 rounded text-slate-500 hover:text-red-400 hover:bg-slate-700/60"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Selected filter parameter editor */}
      {selectedFilter && (() => {
        const def = VIDEO_FILTER_REGISTRY[selectedFilter.type];
        const cost = COST_BADGE[def.costHint];

        return (
          <div className="space-y-2.5 rounded-md border border-slate-800/80 bg-[#090D14]/70 p-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-[11px] font-semibold text-slate-200 truncate">
                  {selectedFilter.name}
                </p>
                <p className="text-[10px] text-slate-500 leading-snug">
                  Costo CPU:{' '}
                  <span className={cost.className}>{cost.label}</span>
                  {' · '}
                  {selectedFilter.enabled ? 'Activo' : 'Omitido (sin carga)'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onChangeFilters(resetFilterInstance(filters, selectedFilter.id));
                  setLutMessage(null);
                }}
                title="Restaurar valores predeterminados"
                aria-label="Restaurar valores predeterminados"
                className="inline-flex items-center gap-1 text-[10px] text-blue-400 hover:text-blue-300 shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            </div>

            {def.paramsSchema.map((field) => {
              const rawVal = selectedFilter.params[field.key];
              if (field.kind === 'select' && field.options) {
                return (
                  <div key={field.key} className="space-y-1">
                    <label className="block text-[11px] text-slate-400">
                      {field.label}
                    </label>
                    <select
                      value={String(rawVal ?? field.options[0].value)}
                      onChange={(e) => {
                        onChangeFilters(
                          updateFilterParams(filters, selectedFilter.id, {
                            [field.key]: e.target.value,
                          })
                        );
                        setLutMessage(null);
                      }}
                      className="w-full px-2 py-1 text-[11px] bg-[#0B0F17] border border-slate-700 rounded text-slate-100 focus:outline-none focus:border-blue-500"
                    >
                      {field.options.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              }

              const numVal = typeof rawVal === 'number' ? rawVal : Number(rawVal ?? 0);
              return (
                <div key={field.key} className="space-y-0.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-slate-400">{field.label}</span>
                    <span className="font-mono tabular-nums text-slate-200">
                      {numVal}
                      {field.unit ? ` ${field.unit}` : ''}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={field.min ?? 0}
                    max={field.max ?? 100}
                    step={field.step ?? 1}
                    value={numVal}
                    onChange={(e) =>
                      onChangeFilters(
                        updateFilterParams(filters, selectedFilter.id, {
                          [field.key]: Number(e.target.value),
                        })
                      )
                    }
                    className="studio-slider w-full"
                  />
                </div>
              );
            })}

            {selectedFilter.type === 'lut_grading' && (
              <div className="space-y-1.5 pt-1 border-t border-slate-800/70">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => cubeInputRef.current?.click()}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-2 py-1 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded text-slate-200"
                  >
                    <Upload className="w-3 h-3" />
                    <span>Importar .cube</span>
                  </button>
                  {selectedFilter.params.lutName && (
                    <button
                      type="button"
                      onClick={() => {
                        onChangeFilters(
                          updateFilterParams(filters, selectedFilter.id, {
                            preset: 'none',
                            lutName: '',
                            lutSize: 0,
                            lutDataB64: '',
                          })
                        );
                        setLutMessage(null);
                      }}
                      className="px-2 py-1 text-[11px] text-slate-400 hover:text-red-400 border border-slate-800 rounded"
                    >
                      Quitar
                    </button>
                  )}
                </div>
                <input
                  ref={cubeInputRef}
                  type="file"
                  accept=".cube"
                  className="hidden"
                  onChange={(e) => void handleImportCube(e)}
                />
                {selectedFilter.params.lutName && (
                  <p className="text-[10px] text-slate-400 truncate">
                    Archivo: <span className="text-slate-200">{String(selectedFilter.params.lutName)}</span>{' '}
                    ({String(selectedFilter.params.lutSize)}³)
                  </p>
                )}
                {(() => {
                  const hasCustomMeta =
                    selectedFilter.params.preset === 'custom' ||
                    Boolean(selectedFilter.params.lutName) ||
                    Boolean(selectedFilter.params.lutDataB64) ||
                    Number(selectedFilter.params.lutSize ?? 0) !== 0;
                  if (!hasCustomMeta) return null;
                  const check = validateStoredLutData(
                    selectedFilter.params.lutSize,
                    selectedFilter.params.lutDataB64
                  );
                  if (check.ok) return null;
                  return (
                    <p className="text-[10px] leading-snug text-amber-400">
                      LUT personalizada inválida ({check.reason}). Reimportá el archivo .cube o pulsá Quitar.
                    </p>
                  );
                })()}
                {lutMessage && (
                  <p
                    className={`text-[10px] leading-snug ${
                      lutMessage.kind === 'error' ? 'text-red-400' : 'text-emerald-400'
                    }`}
                  >
                    {lutMessage.text}
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}
