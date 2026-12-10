import React, { useRef, useState, useEffect } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type EdgeProps
} from '@xyflow/react';
import { ArrowRightLeft, Trash2 } from 'lucide-react';
import { useFlowActions } from '../../context/FlowActionsContext';

export default function ReconnectableSmoothEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style = {},
  markerEnd,
  label,
  selected
}: EdgeProps) {
  const actions = useFlowActions();
  const [isHovered, setIsHovered] = useState(false);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    };
  }, []);

  const handleEnter = () => {
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    setIsHovered(true);
  };

  const handleLeave = () => {
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = setTimeout(() => {
      setIsHovered(false);
    }, 180);
  };

  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 12
  });

  const isMenuOpenForThisEdge = actions?.activeRedirectEdgeId === id;
  const isHighlighted = Boolean(selected || isMenuOpenForThisEdge || isHovered);

  const baseStroke = (style as any)?.stroke || '#818cf8';
  const effectiveStyle: React.CSSProperties = {
    ...style,
    stroke: isMenuOpenForThisEdge || selected ? '#38bdf8' : isHovered ? '#a5b4fc' : baseStroke,
    strokeWidth: isHighlighted ? 3.5 : ((style as any)?.strokeWidth || 2.5),
    filter: isHighlighted ? 'drop-shadow(0 0 6px rgba(56, 189, 248, 0.45))' : undefined,
    transition: 'stroke 150ms ease, stroke-width 150ms ease'
  };

  const hasTextLabel = label !== undefined && label !== null && String(label).trim() !== '';

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        style={effectiveStyle}
        interactionWidth={28}
      />
      {/* Hit-path invisível largo para facilitar hover e clique na seta pontilhada */}
      <path
        d={edgePath}
        fill="none"
        stroke="transparent"
        strokeWidth={28}
        className="react-flow__edge-interaction cursor-pointer"
        onMouseEnter={handleEnter}
        onMouseLeave={handleLeave}
        onClick={(e) => {
          e.stopPropagation();
          actions?.onOpenEdgeRedirectMenu?.(id, { x: e.clientX, y: e.clientY });
        }}
      />

      {(hasTextLabel || isHighlighted) && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: 'all'
            }}
            className="nodrag nopan z-30 flex items-center gap-1 select-none"
            onMouseEnter={handleEnter}
            onMouseLeave={handleLeave}
          >
            {hasTextLabel && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  actions?.onOpenEdgeRedirectMenu?.(id, { x: e.clientX, y: e.clientY });
                }}
                title="Clique para alterar o destino desta seta"
                className={`px-2 py-0.5 rounded-md text-[10px] font-bold shadow-md border transition-all cursor-pointer ${
                  isHighlighted
                    ? 'bg-sky-950/95 text-sky-200 border-sky-400/70'
                    : 'bg-[#18181b]/95 text-zinc-200 border-zinc-700/90 hover:border-sky-400/60'
                }`}
              >
                {String(label)}
              </button>
            )}

            {isHighlighted && (
              <div className="flex items-center gap-0.5 bg-[#14151a]/95 border border-sky-400/50 rounded-lg p-0.5 shadow-[0_6px_20px_rgba(0,0,0,0.55)] backdrop-blur-md animate-in fade-in zoom-in-95 duration-100">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    actions?.onOpenEdgeRedirectMenu?.(id, { x: e.clientX, y: e.clientY });
                  }}
                  title="Alterar bloco de destino desta seta"
                  className="flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold text-sky-300 hover:text-white hover:bg-sky-500/25 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <ArrowRightLeft className="w-3 h-3 shrink-0" />
                  <span>Destino</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    actions?.onDeleteEdge?.(id);
                  }}
                  title="Desconectar esta seta (mantém os blocos)"
                  className="p-1 rounded-md text-zinc-400 hover:text-rose-400 hover:bg-rose-500/15 transition-colors cursor-pointer"
                >
                  <Trash2 className="w-3 h-3 shrink-0" />
                </button>
              </div>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
