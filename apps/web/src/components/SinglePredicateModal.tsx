'use client';

import { CheckCircle2, ChevronRight, Layers, Sparkles, X } from 'lucide-react';
import type { SinglePredicateAnalysis } from '@/lib/ai';
import { useBackClose } from '@/lib/back-handler';

interface SinglePredicateModalProps {
  sentence: string;
  analysis: SinglePredicateAnalysis;
  onClose: () => void;
}

export function SinglePredicateModal({
  sentence,
  analysis,
  onClose,
}: SinglePredicateModalProps) {
  useBackClose(true, onClose);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[85vh] w-full max-w-[min(36rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-line-strong bg-panel text-ink shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-accent-ink" />
            <h3 className="text-sm font-medium text-ink">CCC 单谓语语法断句剖析</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="relative rounded-lg p-1 text-ink-2 after:absolute after:-inset-2 after:content-[''] hover:bg-ink/10 hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content */}
        <div className="space-y-4 overflow-y-auto p-5 text-xs">
          {/* Sentence original */}
          <div className="rounded-xl border border-line bg-ink/10 p-3.5">
            <div className="text-[11px] font-medium text-ink-2 mb-1">长难句原文：</div>
            <div className="text-sm leading-relaxed text-accent-ink font-medium">{sentence}</div>
          </div>

          {/* Core Single Predicate Formula */}
          <div className="rounded-xl border border-accent/30 bg-accent/10 p-3.5 space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-accent-ink">
              <Layers className="h-3.5 w-3.5" />
              <span>核心单谓语骨架（句法主干）</span>
            </div>
            <div className="grid gap-2 sm:grid-cols-3 text-xs">
              <div className="rounded bg-ink/10 p-2">
                <div className="text-[10px] text-ink-2">主语 (Subject)</div>
                <div className="font-medium text-ink mt-0.5">
                  {analysis.subject || '（省略/从句主语）'}
                </div>
              </div>
              <div className="rounded bg-accent/20 border border-accent/40 p-2">
                <div className="text-[10px] text-accent-ink font-medium">唯一主干谓语</div>
                <div className="font-medium text-accent-ink text-sm mt-0.5">
                  {analysis.predicate || '（复合谓语）'}
                </div>
              </div>
              <div className="rounded bg-ink/10 p-2">
                <div className="text-[10px] text-ink-2">宾语 / 表语</div>
                <div className="font-medium text-ink mt-0.5">
                  {analysis.objectOrComplement || '（不及物动词/无宾语）'}
                </div>
              </div>
            </div>
            {analysis.structureFormula && (
              <div className="text-[11px] text-ink-2 font-mono mt-1">
                骨架公式：{analysis.structureFormula}
              </div>
            )}
          </div>

          {/* Non-predicates & Clauses */}
          {((analysis.clauses && analysis.clauses.length > 0) ||
            (analysis.nonPredicates && analysis.nonPredicates.length > 0)) && (
            <div className="grid gap-3 sm:grid-cols-2">
              {/* Clauses */}
              {analysis.clauses && analysis.clauses.length > 0 && (
                <div className="rounded-xl border border-line bg-ink/5 p-3 space-y-2">
                  <div className="font-medium text-accent-ink text-[11px]">
                    从句剥离 ({analysis.clauses.length})
                  </div>
                  <div className="space-y-1.5">
                    {analysis.clauses.map((cl, i) => (
                      <div key={i} className="rounded bg-ink/5 p-2">
                        <div className="flex items-center gap-1 font-medium text-ink-2 text-[10px]">
                          <span className="rounded bg-accent/20 px-1 text-accent-ink">
                            {cl.type}
                          </span>
                          <span>引导词: {cl.connector}</span>
                        </div>
                        <div className="text-ink-2 mt-1 leading-relaxed">{cl.text}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Non-predicates */}
              {analysis.nonPredicates && analysis.nonPredicates.length > 0 && (
                <div className="rounded-xl border border-line bg-ink/5 p-3 space-y-2">
                  <div className="font-medium text-ok text-[11px]">
                    非谓语结构 ({analysis.nonPredicates.length})
                  </div>
                  <div className="space-y-1.5">
                    {analysis.nonPredicates.map((np, i) => (
                      <div key={i} className="rounded bg-ink/5 p-2">
                        <div className="flex items-center gap-1 font-medium text-ink-2 text-[10px]">
                          <span className="rounded bg-ok/15 px-1 text-ok">
                            {np.form}
                          </span>
                          <span>充当: {np.role}</span>
                        </div>
                        <div className="text-ink-2 mt-1 leading-relaxed">{np.text}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Teacher Bi / CCC Guidance */}
          {analysis.explanation && (
            <div className="rounded-xl border border-line bg-ink/10 p-3.5 space-y-1">
              <div className="text-[11px] font-medium text-ink-2">毕老师极简断句点拨：</div>
              <div className="text-xs leading-relaxed text-ink">
                {analysis.explanation}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
