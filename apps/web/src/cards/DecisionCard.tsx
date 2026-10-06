import type { Card } from '../../../../packages/contracts/src/interaction/index.js';
export function DecisionCard({
  card,
  busy,
  onChoose,
}: {
  card: Card;
  busy: boolean;
  onChoose: (option: Card['options'][number]) => void;
}) {
  return (
    <section className="decision-panel">
      <div className="eyebrow">由你决定</div>
      <h3>{card.title}</h3>
      <p>{card.explanation}</p>
      <div className="choices">
        {card.options.map((option, index) => (
          <button
            key={option.id}
            disabled={busy}
            className={`choice ${index === 0 ? 'primary' : ''}`}
            onClick={() => onChoose(option)}
          >
            <span>{option.label}</span>
            <span className="choice-arrow">↗</span>
          </button>
        ))}
      </div>
    </section>
  );
}
