import test from 'node:test';
import assert from 'node:assert/strict';
import { cardPriceTemplate } from './cardPrice.js';

const base = {
  id: 'pkg-0',
  total: '32 176,81',
  noFlight: '25 499,99',
  flight: '6 676,82',
  transport: '0,00',
  transportIncluded: false,
  infoIcon: '<svg></svg>',
};

test('card price shows a note that bus transport is not included when transportPrice is 0', () => {
  const html = cardPriceTemplate(base);
  assert.match(html, /class="price-note">Transport bus non inclus \(≈ 200 SAR\)<\/span>/);
  assert.match(
    html,
    /<div class="tooltip-row"><span>Transport bus<\/span><span>Non inclus \(≈ 200 SAR\)<\/span><\/div>/,
  );
});

test('card price states that the price is for a quadruple room', () => {
  const html = cardPriceTemplate(base);
  assert.match(html, /class="price-label">Prix total \(chambre quadruple\)<\/span>/);
});

test('price tooltip lists bus transport as not included before total', () => {
  const html = cardPriceTemplate(base);
  assert.ok(html.indexOf('<span>Transport bus</span>') < html.indexOf('<span>Total</span>'));
});

test('card price shows transport amount when transport is included', () => {
  const html = cardPriceTemplate({
    ...base,
    id: 'pkg-1',
    total: '34 902,97',
    noFlight: '29 000,00',
    flight: '5 738,80',
    transport: '164,17',
    transportIncluded: true,
  });
  assert.match(html, /Transport bus inclus \(164,17 SAR\)/);
  assert.match(html, /<div class="tooltip-row"><span>Transport bus<\/span><span>164,17 SAR<\/span><\/div>/);
  assert.doesNotMatch(html, /Transport bus non inclus/);
});

test('card price shows transport included without amount when no transport price is known', () => {
  const html = cardPriceTemplate({
    ...base,
    transport: '0,00',
    transportIncluded: true,
  });
  assert.match(html, /class="price-note price-note-included">Transport bus inclus<\/span>/);
  assert.match(html, /<div class="tooltip-row"><span>Transport bus<\/span><span>Inclus<\/span><\/div>/);
  assert.doesNotMatch(html, /Non inclus/);
});
