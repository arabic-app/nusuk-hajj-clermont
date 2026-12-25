export function cardPriceTemplate({ id, total, noFlight, flight, transport, transportIncluded, infoIcon }) {
  const transportValue = transportIncluded ? `${transport} SAR` : 'Non inclus (≈ 200 SAR)';
  const noteClass = transportIncluded ? 'price-note price-note-included' : 'price-note';
  const noteText = transportIncluded
    ? `Transport bus inclus (${transport} SAR)`
    : 'Transport bus non inclus (≈ 200 SAR)';

  return `
      <div>
        <div class="price-block">
          <span class="price-value">${total}</span>
          <span class="price-currency">SAR</span>
          <div class="price-info-wrap">
            <button class="info-btn" type="button" aria-label="Détail du prix" aria-expanded="false" aria-controls="${id}-tooltip" data-tooltip-btn="${id}">
              ${infoIcon}
            </button>
            <div class="price-tooltip" id="${id}-tooltip" role="dialog" aria-label="Détail du prix">
              <p class="tooltip-title">Détail du prix</p>
              <div class="tooltip-row"><span>Prix sans vol</span><span>${noFlight} SAR</span></div>
              <div class="tooltip-row"><span>Prix vol</span><span>${flight} SAR</span></div>
              <div class="tooltip-row"><span>Transport bus</span><span>${transportValue}</span></div>
              <div class="tooltip-row total"><span>Total</span><span>${total} SAR</span></div>
            </div>
          </div>
        </div>
        <span class="price-label">Prix total (chambre quadruple)</span>
        <span class="${noteClass}">${noteText}</span>
      </div>`;
}
