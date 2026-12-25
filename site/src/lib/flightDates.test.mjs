import test from 'node:test';
import assert from 'node:assert/strict';
import { pickDisplayDates } from './flightDates.js';

test('display uses flight dates when present, formatted as DD/MM/YYYY', () => {
  const row = {
    days: '19',
    departureDate: '06/05/2027',
    returnDate: '27/05/2027',
    flightDepartureDate: '2027-05-06',
    flightReturnDate: '2027-05-26',
  };

  assert.deepEqual(pickDisplayDates(row), { depDate: '06/05/2027', retDate: '26/05/2027', days: 20 });
});

test('display falls back to selection dates and days when flight dates are missing', () => {
  const row = {
    days: '19',
    departureDate: '06/05/2027',
    returnDate: '27/05/2027',
    flightDepartureDate: null,
    flightReturnDate: null,
  };

  assert.deepEqual(pickDisplayDates(row), { depDate: '06/05/2027', retDate: '27/05/2027', days: 19 });
});

test('display days is the difference between the two flight dates', () => {
  assert.equal(
    pickDisplayDates({ flightDepartureDate: '2027-05-02', flightReturnDate: '2027-05-21' }).days,
    19,
  );
  assert.equal(
    pickDisplayDates({ flightDepartureDate: '2027-05-30', flightReturnDate: '2027-06-03' }).days,
    4,
  );
});
