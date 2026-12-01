import type { AppearanceSettings } from '@auto-adv/schema';
import { RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, Card, Segmented, Slider, Toggle } from '../components/ui.tsx';
import { APPEARANCE_DEFAULTS, useAppearance } from '../lib/appearance.tsx';
import { useLens } from '../lib/lens.ts';

/** 设置 → 外观（22.6）：玻璃的材质和光晕。拖动时立刻生效，停下来才存。 */
export function AppearanceTab() {
  const { appearance: a, update } = useAppearance();
  const changed = (Object.keys(APPEARANCE_DEFAULTS) as (keyof AppearanceSettings)[]).some((k) => a[k] !== APPEARANCE_DEFAULTS[k]);

  const num = (key: 'blur' | 'refraction' | 'chroma' | 'glow' | 'grain', label: string, desc: string, max: number, unit: string) => (
    <Row label={label} desc={desc} isDefault={a[key] === APPEARANCE_DEFAULTS[key]} onReset={() => update({ [key]: APPEARANCE_DEFAULTS[key] })}>
      <div className="flex items-center gap-3">
        <div className="w-56">
          <Slider value={a[key]} min={0} max={max} onChange={(v) => update({ [key]: v })} label={label} testId={`appearance-${key}`} />
        </div>
        <span className="w-12 text-right text-xs text-muted tabular-nums">
          {a[key]}
          {unit}
        </span>
      </div>
    </Row>
  );

  return (
    <div className="mx-auto grid max-w-5xl gap-5 lg:grid-cols-[minmax(0,1fr)_300px]" data-testid="appearance-settings">
      <div className="space-y-4">
        <Card className="p-2">
          <Section title="材质">
            {num('blur', '磨砂', '玻璃后面的画面糊得多厉害。', 40, 'px')}
            {num('refraction', '折射', '玻璃边缘把后面的画面往里弯的程度。调到 0 就不做折射，只留磨砂，最省显卡。', 180, '')}
            {num('chroma', '色散', '折射边缘红绿蓝分开的程度，像真玻璃边上的彩边。', 24, '')}
            {num('grain', '颗粒', '玻璃表面细细的磨砂颗粒。', 100, '%')}
          </Section>
        </Card>
        <Card className="p-2">
          <Section title="光">
            {num('glow', '光晕', '按钮、选中项和背景极光的发光强度。', 150, '%')}
            <Row
              label="背景跟随世界配色"
              desc="背景的光从当前世界的画面里取颜色；鼠标停在某个世界上时，背景换成它的颜色。"
              isDefault={a.followWorld === APPEARANCE_DEFAULTS.followWorld}
              onReset={() => update({ followWorld: APPEARANCE_DEFAULTS.followWorld })}
            >
              <Toggle checked={a.followWorld} onChange={(v) => update({ followWorld: v })} label="背景跟随世界配色" testId="appearance-followWorld" />
            </Row>
            <Row
              label="鼠标光"
              desc="背景里跟着鼠标走的一小团柔光。只在背景上，不会照到玻璃。"
              isDefault={a.pointerLight === APPEARANCE_DEFAULTS.pointerLight}
              onReset={() => update({ pointerLight: APPEARANCE_DEFAULTS.pointerLight })}
            >
              <Toggle checked={a.pointerLight} onChange={(v) => update({ pointerLight: v })} label="鼠标光" testId="appearance-pointerLight" />
            </Row>
          </Section>
        </Card>
        <Card className="p-2">
          <Section title="动效">
            <Row
              label="动效"
              desc="「跟随系统」时，系统里开了“减少动态效果”就减少。减少后弹簧、漂移和淡入淡出都会变成直接切换。"
              isDefault={a.motion === APPEARANCE_DEFAULTS.motion}
              onReset={() => update({ motion: APPEARANCE_DEFAULTS.motion })}
            >
              <Segmented
                size="sm"
                value={a.motion}
                onChange={(v) => update({ motion: v })}
                testIdPrefix="appearance-motion"
                items={[
                  { value: 'system', label: '跟随系统' },
                  { value: 'full', label: '完整' },
                  { value: 'reduced', label: '减少' },
                ]}
              />
            </Row>
          </Section>
        </Card>
      </div>
      <div className="space-y-3 lg:sticky lg:top-0 lg:self-start">
        <Preview />
        <Button variant="secondary" className="w-full" disabled={!changed} onClick={() => update({ ...APPEARANCE_DEFAULTS })} data-testid="appearance-reset-all">
          <RotateCcw className="size-3.5" strokeWidth={1.8} />
          全部恢复默认
        </Button>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className="px-4 pt-3 pb-1 text-[11px] tracking-[.08em] text-faint">{title}</div>
      <div className="divide-y divide-white/[.05]">{children}</div>
    </div>
  );
}

function Row({ label, desc, children, isDefault, onReset }: { label: string; desc: string; children: ReactNode; isDefault: boolean; onReset: () => void }) {
  return (
    <div className="flex items-center gap-6 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 text-sm">
          {label}
          {!isDefault && (
            <button type="button" onClick={onReset} className="press rounded-full px-1.5 text-[11px] text-faint hover:bg-white/[.06] hover:text-fg" title="恢复默认">
              恢复默认
            </button>
          )}
        </div>
        <p className="mt-0.5 text-xs leading-relaxed text-faint">{desc}</p>
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** 一块样张玻璃：后面放几条彩色的光，拖滑块时能直接看到折射和色散。 */
function Preview() {
  const lens = useLens<HTMLDivElement>({ bezel: 22, dim: 0.7 });
  return (
    <div className="relative h-56 overflow-hidden rounded-2xl bg-[#080a12] shadow-[var(--edge-sm)]">
      <div aria-hidden className="absolute inset-0">
        <div className="absolute top-6 -left-6 h-10 w-[130%] -rotate-12 bg-gradient-to-r from-iri-1 via-iri-2 to-iri-3 opacity-90" />
        <div className="absolute top-24 -left-4 h-6 w-[130%] rotate-6 bg-gradient-to-r from-iri-4 via-iri-5 to-iri-1 opacity-80" />
        <div className="absolute bottom-8 left-10 size-16 rounded-full bg-[var(--g2)] opacity-80" />
        <div className="absolute right-8 bottom-4 size-24 rounded-full bg-[var(--g1)] opacity-70" />
        <div className="absolute inset-x-0 top-[46%] text-center font-serif text-4xl text-white/80">流光</div>
      </div>
      <div ref={lens} className="glass glass-clear absolute inset-x-8 inset-y-10 grid place-items-center rounded-[22px]">
        <span className="text-xs text-white/75">样张</span>
      </div>
    </div>
  );
}
