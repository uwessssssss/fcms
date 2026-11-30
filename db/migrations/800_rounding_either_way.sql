-- 800: rounding goes either way.
--
-- 790 settled cents no one can hand in as ROUNDING. The settlement_sign check
-- wants every settlement but an overage below zero, so an attendant who handed
-- in the next whole shilling UP (75,750 for 75,749.60 owed) had the close
-- refused outright -- the browser close test caught it in CI. Rounding, like an
-- agreed price, may fall on either side.
ALTER TABLE money_movement DROP CONSTRAINT settlement_sign;
ALTER TABLE money_movement ADD CONSTRAINT settlement_sign CHECK (
  entry <> 'SETTLEMENT'
  OR (settlement = 'OVERAGE' AND amount > 0)
  OR settlement::text IN ('PRICE_AGREEMENT', 'ROUNDING')
  OR (settlement <> 'OVERAGE' AND amount < 0));
