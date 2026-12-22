import { usePrefersReducedMotion } from '../../lib/scrollPlay';
import { C, FigText, Glyph, polar, r1 } from './shared';

export type NetStep = 0 | 1 | 2;

export interface NetFigureLabels {
  you: string;
  /** Who asks (a friend of a friend). */
  asker: string;
  /** Amount tag on the request path. */
  amount: string;
  chatTitle: string;
  rtl: boolean;
  aria: string;
}

export const NET_LABELS_RU: NetFigureLabels = {
  you: 'Вы',
  asker: 'Автор',
  amount: '300 $',
  chatTitle: 'Чат участников',
  rtl: false,
  aria: 'Схема сети',
};

export interface NetFigureProps {
  /** 0 rings, 1 request path, 2 chat. */
  step: NetStep;
  /** Texts; i18n wiring passes translated strings here. Defaults are Russian. */
  labels?: Partial<NetFigureLabels>;
  className?: string;
}

const CX = 160;
const CY = 150;
const R1 = 74;
const R2 = 126;

const CHAT = { x: 35, width: 250, height: 54, anchorY: 238, bottom: 290, textOffset: 82 };

function ChatCard({ chatTitle, rtl }: Pick<NetFigureLabels, 'chatTitle' | 'rtl'>) {
  const y = CHAT.bottom - CHAT.height;
  const centerY = y + CHAT.height / 2;
  const fromStart = (offset: number) => CHAT.x + (rtl ? CHAT.width - offset : offset);

  return (
    <g className="net-chat" direction={rtl ? 'rtl' : 'ltr'}>
      <rect x={CHAT.x} y={y} width={CHAT.width} height={CHAT.height} rx={27} fill={C.paper} stroke={C.line} />
      {[
        [C.care, C.onCare],
        [C.ink, C.canvas],
        [C.muted, C.canvas],
      ].map(([bg, fg], i) => {
        const x = fromStart(26 + i * 18);
        return (
          <g key={i}>
            <circle cx={x} cy={centerY} r={12} fill={bg!} stroke={C.paper} strokeWidth={2} />
            <Glyph x={x} y={centerY} r={11} color={fg!} />
          </g>
        );
      })}
      <FigText x={fromStart(CHAT.textOffset)} y={centerY + 5} size={13} weight={800} color={C.ink} anchor="start">
        {chatTitle}
      </FigText>
    </g>
  );
}

/** The network around you in three frames. viewBox 320x300. */
export function NetFigure({ step, labels, className }: NetFigureProps) {
  const reduce = usePrefersReducedMotion();
  const L = { ...NET_LABELS_RU, ...labels };

  const ring1 = Array.from({ length: 6 }, (_, i) => ({ i, ...polar(CX, CY, -90 + i * 60, R1) }));
  const kids = ring1.flatMap((_p, i) =>
    [-18, 18].map((d, k) => ({ p: i, k, ...polar(CX, CY, -90 + i * 60 + d, R2) })),
  );
  const asker = kids.find((k) => k.p === 1 && k.k === 1)!; // top right, a child of the second person
  const ask = ring1[1]!;
  const helper = ring1[4]!;

  const hot1 = step === 1 ? [1] : step === 2 ? [1, 4] : [];
  const dim = step > 0;

  const label = (x: number, y: number, r: number, name: string, color: string) => (
    <FigText x={r1(x)} y={r1(y + r + 13)} size={11} weight={700} color={color}>
      {name}
    </FigText>
  );
  const ava = (x: number, y: number, r: number, i: number) => (
    <g key={i}>
      <circle cx={r1(x)} cy={r1(y)} r={r} fill={C.paper} stroke={C.lineStrong} strokeWidth={1.5} />
      <Glyph x={r1(x)} y={r1(y)} r={r} color={C.ink} />
    </g>
  );
  const avaHot = (x: number, y: number, r: number, name?: string) => (
    <g>
      <circle cx={r1(x)} cy={r1(y)} r={r} fill={C.careSoft} stroke={C.care} strokeWidth={2} />
      <Glyph x={r1(x)} y={r1(y)} r={r} color={C.care} />
      {name ? label(x, y, r, name, C.care) : null}
    </g>
  );

  const you = (
    <g>
      {step === 0 && <circle cx={CX} cy={CY} r={32} fill="none" stroke={C.care} strokeWidth={1.5} opacity={0.45} />}
      <circle cx={CX} cy={CY} r={22} fill={C.care} />
      <FigText x={CX} y={CY + 5} size={13} weight={800} color={C.onCare}>
        {L.you}
      </FigText>
    </g>
  );

  const requestPath = `M${r1(asker.x)} ${r1(asker.y)} L${r1(ask.x)} ${r1(ask.y)} L${CX} ${CY}`;

  return (
    <svg viewBox="0 0 320 300" role="img" aria-label={L.aria} className={className}>
      <g opacity={dim ? 0.38 : 1} style={reduce ? undefined : { transition: 'opacity var(--dur-base, .26s)' }}>
        <circle cx={CX} cy={CY} r={R1} fill="none" stroke={C.line} strokeDasharray="2 6" strokeLinecap="round" />
        <circle cx={CX} cy={CY} r={R2} fill="none" stroke={C.line} strokeDasharray="2 6" strokeLinecap="round" opacity={0.8} />
        {ring1.map((p) => (
          <line key={p.i} x1={CX} y1={CY} x2={r1(p.x)} y2={r1(p.y)} stroke={C.lineStrong} strokeWidth={1.5} />
        ))}
        {kids.map((k) => (
          <line key={`l${k.p}-${k.k}`} x1={r1(ring1[k.p]!.x)} y1={r1(ring1[k.p]!.y)} x2={r1(k.x)} y2={r1(k.y)} stroke={C.line} strokeWidth={1.2} />
        ))}
        {kids.map((k) =>
          k === asker && step > 0 ? null : (
            <circle key={`k${k.p}-${k.k}`} cx={r1(k.x)} cy={r1(k.y)} r={7} fill={C.surface2} stroke={C.lineStrong} strokeWidth={1.2} />
          ),
        )}
        {ring1.map((p) => (hot1.includes(p.i) ? null : ava(p.x, p.y, 17, p.i)))}
      </g>

      {step === 1 && (
        <>
          <path d={requestPath} fill="none" stroke={C.care} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
          {avaHot(ask.x, ask.y, 17)}
          {avaHot(asker.x, asker.y, 15, L.asker)}
          <g>
            <rect x={r1(asker.x - 40)} y={r1(asker.y - 40)} width={50} height={22} rx={11} fill={C.care} />
            <FigText x={r1(asker.x - 15)} y={r1(asker.y - 25)} size={11} weight={800} color={C.onCare}>
              {L.amount}
            </FigText>
          </g>
          {!reduce && (
            <circle r={5} fill={C.care}>
              <animateMotion dur="2.2s" repeatCount="indefinite" path={requestPath} />
            </circle>
          )}
          {you}
        </>
      )}

      {step === 2 && (
        <>
          {[helper, ask, asker].map((p, i) => (
            <line key={i} x1={r1(p.x)} y1={r1(p.y)} x2={CX} y2={CHAT.anchorY} stroke={C.care} strokeWidth={2} strokeLinecap="round" opacity={0.7} />
          ))}
          {avaHot(helper.x, helper.y, 17)}
          {avaHot(ask.x, ask.y, 17)}
          {avaHot(asker.x, asker.y, 15, L.asker)}
          {you}
          <ChatCard {...L} />
        </>
      )}

      {step === 0 && you}
    </svg>
  );
}
