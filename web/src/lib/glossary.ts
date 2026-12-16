// One sentence per term, in a manager's words. Every screen that uses one of
// these words explains it the same way, from here.
export const GLOSSARY = {
  book: 'Book stock is what the tank should hold: the last closing dip, plus deliveries and fuel returned to it, minus what its meters counted and bulk draws.',
  dip: 'A dip is the litres measured in the tank with the dipstick or the gauge, read at each shift open and close.',
  variance: 'Variance is the closing dip minus the book stock. Below zero is fuel missing; above zero is fuel the books did not expect.',
  averageRate: 'The average rate is the month\'s average exchange rate. Sales, margin and the month\'s result happen across the month, so they are converted at it.',
  closingRate: 'The closing rate is the exchange rate on the last day of the month. Cash, debtors, stock and what is owed are held at the month\'s end, so they are converted at it.',
  reorderLevel: 'The reorder level is the litres left in a tank when you order. At or below it the tank is critical, shown red, and listed in the dashboard alerts. Head office sets it for each tank.',
  tolerance: 'Tolerance is how far a tank may vary, in litres or as a share of litres sold, before it is flagged as a loss.',
  manual: 'The manual meter is the mechanical totalizer on the pump. It is the legal figure the attendant is billed on.',
  electronic: 'The electronic meter is the pump computer\'s total. Its litres must agree with the manual meter\'s, within one litre unless the company set otherwise.',
  divergence: 'Divergence is the gap between the litres on a nozzle\'s manual and electronic meters. Beyond the tolerance the close needs a reason.',
  rtt: 'Return to tank (RTT) is fuel pumped and poured back into the tank. It comes off the litres before pricing: it is not a sale.',
  expected: 'Expected cash is fuel sold plus shop sales, less mobile money, card, vouchers, credit sales, agreed-price differences, discounts and cash already dropped in the safe.',
  short: 'A short is cash counted below expected cash. It stands against the attendant by name, and the shift does not close until it has a reason.',
  drop: 'A cash drop is money taken off an attendant during the shift and put in the safe, so less cash sits at the pump.',
  safefill: 'Safe fill is the most the tank should hold, leaving room for the fuel to expand.',
  deadstock: 'Dead stock is the fuel below the pump\'s suction line. It is in the tank but cannot be sold.',
  ullage: 'Ullage is the room left in the tank up to its safe fill: what the next delivery can hold.',
  rounding: 'Rounding is the small difference left when cash is counted in the smallest note or coin in use.',
  opening: 'An opening balance is what the company had on the day before it started in FCMS: fuel in each tank, goods on each shelf, what each customer owed and what was owed to each supplier. It comes from the old system\'s closing figures, is entered once, and is brought into the books against the owner\'s equity.',
  credit: 'A credit sale is fuel given now and paid for later by a customer with an account and a limit.',
} as const;

export type GlossaryKey = keyof typeof GLOSSARY;
