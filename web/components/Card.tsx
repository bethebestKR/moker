const SUIT: Record<string, string> = { s: '♠', h: '♥', d: '♦', c: '♣' };

/** Playing card, 4-color deck. card=null renders the back, undefined renders an empty slot. */
export function PCard({ card, w, className = '', deal }: { card?: string | null; w?: number; className?: string; deal?: boolean }) {
  const style = w ? ({ '--w': `${w}px` } as React.CSSProperties) : undefined;
  if (card === undefined) return <div className={`pcard empty-slot ${className}`} style={style} />;
  if (card === null) return <div className={`pcard back ${deal ? 'deal' : ''} ${className}`} style={style} />;
  const r = card[0] === 'T' ? '10' : card[0];
  const s = card[1];
  return (
    <div className={`pcard ${s} ${deal ? 'deal' : ''} ${className}`} style={style}>
      <span className="r">{r}</span>
      <span className="s">{SUIT[s]}</span>
      <span className="big">{SUIT[s]}</span>
    </div>
  );
}

export function MiniCards({ cards }: { cards: (string | null)[] }) {
  return (
    <span className="mini-cards">
      {cards.map((c, i) => (
        <PCard key={i} card={c} />
      ))}
    </span>
  );
}
