export function calculateOrderTotals({ serviceAmountPaise, discountPaise = 0, additionalChargesPaise = 0, taxRateBps = 0 }) {
  const service = Number(serviceAmountPaise);
  const discount = Number(discountPaise);
  const additional = Number(additionalChargesPaise);
  const taxRate = Number(taxRateBps);

  if (![service, discount, additional, taxRate].every(Number.isSafeInteger) || service < 0 || discount < 0 || additional < 0 || taxRate < 0) {
    throw new Error('Invalid pricing values');
  }

  const appliedDiscountPaise = Math.min(discount, service);
  const taxableAmountPaise = Math.max(0, service - appliedDiscountPaise + additional);
  const taxPaise = Math.round((taxableAmountPaise * taxRate) / 10000);
  const payableAmountPaise = taxableAmountPaise + taxPaise;

  return {
    serviceAmountPaise: service,
    discountPaise: appliedDiscountPaise,
    additionalChargesPaise: additional,
    taxPaise,
    payableAmountPaise
  };
}

export const rupeesToPaise = value => Math.round(Number(value) * 100);
