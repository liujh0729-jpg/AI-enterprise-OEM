import { absWaterfall } from './abs-waterfall';

describe('absWaterfall', () => {
  it('conserves cash and retires all tranches for a bullet pool', () => {
    const result = absWaterfall({
      poolBalance: 1000,
      poolRate: 0.06,
      periods: 3,
      amortization: 'bullet',
      defaultRate: 0,
      prepaymentRate: 0,
      recoveryRate: 0.4,
      tranches: [
        { name: 'Senior', balance: 800, rate: 0.05, seniority: 1 },
        { name: 'Mezz', balance: 150, rate: 0.07, seniority: 2 },
        { name: 'Equity', balance: 50, rate: 0, seniority: 3 },
      ],
    });
    expect(result.periods).toHaveLength(3);
    for (const period of result.periods) {
      expect(Math.abs(period.cashFlowCheck)).toBeLessThan(1e-8);
      expect(Math.abs(period.poolCheck)).toBeLessThan(1e-8);
    }
    expect(result.pool.endingBalance).toBe(0);
    expect(
      result.tranches.every((tranche) => tranche.endingBalance === 0),
    ).toBe(true);
    expect(
      result.tranches.find((tranche) => tranche.name === 'Senior')?.wal,
    ).toBeCloseTo(0.25, 3);
  });

  it('amortizes a level-principal pool when the rate is zero', () => {
    const result = absWaterfall({
      poolBalance: 1200,
      poolRate: 0,
      periods: 12,
      amortization: 'amortizing',
      defaultRate: 0,
      prepaymentRate: 0,
      recoveryRate: 0,
      tranches: [{ name: 'Senior', balance: 1200, rate: 0, seniority: 1 }],
    });
    expect(result.pool.scheduledPrincipal).toBeCloseTo(1200, 12);
    expect(result.periods[0].scheduledPrincipal).toBeCloseTo(100, 12);
    expect(
      result.periods.every((period) => Math.abs(period.cashFlowCheck) < 1e-8),
    ).toBe(true);
    expect(result.tranches[0].endingBalance).toBe(0);
  });

  it('allocates default losses to junior tranches first', () => {
    const result = absWaterfall({
      poolBalance: 1000,
      poolRate: 0.06,
      periods: 2,
      amortization: 'bullet',
      defaultRate: 0.12,
      prepaymentRate: 0,
      recoveryRate: 0,
      tranches: [
        { name: 'Senior', balance: 800, rate: 0.05, seniority: 1 },
        { name: 'Mezz', balance: 150, rate: 0.07, seniority: 2 },
        { name: 'Equity', balance: 50, rate: 0, seniority: 3 },
      ],
    });
    expect(
      result.tranches.find((tranche) => tranche.name === 'Senior')?.loss,
    ).toBe(0);
    expect(
      result.tranches.find((tranche) => tranche.name === 'Equity')?.loss,
    ).toBeGreaterThan(0);
    expect(result.pool.maxCashFlowError).toBeLessThan(1e-8);
  });

  it('reports trigger warnings when thresholds are breached', () => {
    const result = absWaterfall({
      poolBalance: 1000,
      poolRate: 0.06,
      periods: 2,
      amortization: 'bullet',
      defaultRate: 0.2,
      prepaymentRate: 0,
      recoveryRate: 0,
      ocTrigger: 1.1,
      defaultTrigger: 0.05,
      tranches: [
        { name: 'Senior', balance: 800, rate: 0.05, seniority: 1 },
        { name: 'Equity', balance: 200, rate: 0, seniority: 2 },
      ],
    });
    expect(result.warnings.join(' ')).toContain('触发');
  });

  it('books bullet principal in the period that actually pays it', () => {
    const result = absWaterfall({
      poolBalance: 1000,
      poolRate: 0,
      periods: 3,
      amortization: 'bullet',
      defaultRate: 0,
      prepaymentRate: 0,
      recoveryRate: 0,
      tranches: [
        { name: 'Senior', balance: 800, rate: 0, seniority: 1 },
        { name: 'Equity', balance: 200, rate: 0, seniority: 2 },
      ],
    });
    const names = result.tranches.map((tranche) => tranche.name);
    expect(names).toEqual(['Senior', 'Equity']);
    // cashFlows[0] 是投资流出；本金只落在最后一期，前两期不出现本金。
    expect(result.tranches[0].cashFlows).toEqual([-800, 0, 0, 800]);
    expect(result.tranches[1].cashFlows).toEqual([-200, 0, 0, 200]);
    const paid = result.periods.map((period) => period.tranchePrincipal);
    expect(paid).toEqual([0, 0, 1000]);
    expect(result.periods[0].tranches[0].principal).toBe(0);
    expect(result.periods[2].tranches[0].principal).toBe(800);
  });

  it('books level principal in every amortizing period', () => {
    const result = absWaterfall({
      poolBalance: 1200,
      poolRate: 0,
      periods: 12,
      amortization: 'amortizing',
      defaultRate: 0,
      prepaymentRate: 0,
      recoveryRate: 0,
      tranches: [{ name: 'Senior', balance: 1200, rate: 0, seniority: 1 }],
    });
    const flows = result.tranches[0].cashFlows;
    expect(flows[0]).toBe(-1200);
    expect(flows.slice(1)).toEqual(Array<number>(12).fill(100));
  });

  it('is deterministic for identical input', () => {
    const input = {
      poolBalance: 1000,
      poolRate: 0.06,
      periods: 12,
      amortization: 'amortizing' as const,
      defaultRate: 0.02,
      prepaymentRate: 0.05,
      recoveryRate: 0.4,
      tranches: [
        { name: 'Senior', balance: 700, rate: 0.04, seniority: 1 },
        { name: 'Equity', balance: 300, rate: 0, seniority: 2 },
      ],
      ocTrigger: 1.2,
    };
    expect(absWaterfall(input)).toEqual(absWaterfall(input));
  });
});
